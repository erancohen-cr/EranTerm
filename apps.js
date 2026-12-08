// Applications module, pure main-side core: OS scoping (os -> flavor -> version), per-OS config resolve,
// one check script per app per server (POSIX or PowerShell), parsing, and transition-only events.
const { shq } = require('./util');

const KNOWN_OS = {
  linux: {
    families: [{ key: '~rhel', label: 'Red Hat family' }, { key: '~debian', label: 'Debian family' }, { key: '~suse', label: 'SUSE family' }],
    flavors: [['rhel', 'Red Hat Enterprise Linux'], ['centos', 'CentOS'], ['rocky', 'Rocky Linux'], ['almalinux', 'AlmaLinux'], ['ol', 'Oracle Linux'],
      ['amzn', 'Amazon Linux'], ['fedora', 'Fedora'], ['ubuntu', 'Ubuntu'], ['debian', 'Debian'], ['sles', 'SUSE Linux Enterprise'],
      ['opensuse-leap', 'openSUSE Leap'], ['alpine', 'Alpine'], ['arch', 'Arch']].map(([key, label]) => ({ key, label })),
  },
  macos: { flavors: [{ key: 'macos', label: 'macOS' }] },
  windows: { flavors: [{ key: 'server', label: 'Windows Server' }, { key: 'client', label: 'Windows 10/11' }] },
};

// ---- OS scoping ----
const words = v => (Array.isArray(v) ? v : String(v || '').split(/\s+/)).filter(Boolean);
const cmpVer = (a, b) => { // numeric, part by part: 9.2 vs 10 -> -1
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
};
function versionOk(want, have) {
  want = String(want || '').trim();
  if (!want) return true;
  if (!have) return false;
  if (!/^[<>=]/.test(want)) return have === want || have.startsWith(want + '.'); // prefix: '9' matches 9.2, not 19
  return want.split(/\s+/).every(t => {
    const [, op, v] = t.match(/^(>=|<=|>|<|=)?([\d.]+)$/) || [];
    if (!v) return false;
    const c = cmpVer(have, v);
    return { '>=': c >= 0, '<=': c <= 0, '>': c > 0, '<': c < 0, '=': c === 0 }[op || '='];
  });
}
const targetOk = (t, sys) => t.os === sys.os &&
  (!t.flavors?.length || t.flavors.some(f => f[0] === '~' ? sys.osFlavor === f.slice(1) || words(sys.osLike).includes(f.slice(1)) : f === sys.osFlavor)) &&
  versionOk(t.version, sys.osVersion);
const appliesTo = (when, sys) => !when?.length || when.some(t => targetOk(t, sys || {}));
// First entry of an ordered [{when, value}] list that applies. ponytail: a bare string counts as "all".
const pick = (list, sys) => typeof list === 'string' ? list : list?.find(e => appliesTo(e.when, sys))?.value;

// ---- OS facts (detected at login) ----
const osFactsCmd = `if [ -r /etc/os-release ]; then ( . /etc/os-release; echo "ID=$ID"; echo "ID_LIKE=$ID_LIKE"; echo "VERSION_ID=$VERSION_ID" )
else echo "ID=macos"; echo "VERSION_ID=$(sw_vers -productVersion 2>/dev/null)"; fi`;
const osFactsWinCmd = `$o = Get-CimInstance Win32_OperatingSystem; $c = $o.ProductType -eq 1
"FLAVOR=$(if ($c) {'client'} else {'server'})"
"VERSION=$(if ($c) { if ($o.Caption -match '11') {'11'} else {'10'} } elseif ($o.Caption -match '(20\\d\\d)') {$Matches[1]} else {$o.Version})"`;
function parseOsFacts(out, os) {
  const f = {};
  for (const l of String(out).split(/\r?\n/)) { const m = l.match(/^(\w+)=(.*)$/); if (m) f[m[1]] = m[2].trim().replace(/^["']|["']$/g, ''); }
  return os === 'windows' ? { osFlavor: f.FLAVOR || '', osLike: '', osVersion: f.VERSION || '' }
    : { osFlavor: f.ID || (os === 'macos' ? 'macos' : ''), osLike: f.ID_LIKE || '', osVersion: f.VERSION_ID || '' };
}

// A log path ending in / or \ is a folder: the log's name is the file in it.
const logFile = (p, name) => (p && name && /[\\/]$/.test(p) ? p + name : p);
// ---- resolve: type + app overrides -> flat config for one server's OS ----
function resolve(app, type, sys) {
  const c = { ...type, ...app.overrides };
  const path = pick(c.path, sys) ?? '';
  const sub = s => (s == null ? s : String(s).replaceAll('{app}', path));
  return {
    path, port: c.port || null, http: c.http?.url ? c.http : null,
    versionCmd: sub(pick(c.version?.command, sys)) || null, versionRegex: c.version?.regex || null,
    osName: pick(c.osName, sys) || null, // name as listed in Inventory (Apps, then Packages)
    logs: (c.logs || []).filter(l => appliesTo(l.when, sys)).map(l => ({ id: l.id, name: l.name, path: logFile(sub(pick(l.path, sys)), l.name), mode: l.mode || 'none', alert: l.alert || null })).filter(l => l.path),
    processes: (c.processes || []).filter(p => appliesTo(p.when, sys) && p.cmdMatch).map(p => ({ id: p.id, name: p.name, cmdMatch: p.cmdMatch, min: p.min ?? 1 })),
    services: (c.services || []).filter(v => appliesTo(v.when, sys) && v.service).map(v => ({ id: v.id, name: v.name || v.service, service: v.service })),
  };
}

// ---- check scripts: sections delimited by @@NAME@@ lines ----
const psq = s => `'${String(s).replace(/'/g, "''")}'`;
const offOf = (offsets, path) => Number.isFinite(offsets?.[path]) ? offsets[path] : null; // null = first check: start at the end

function posixScript(cfg, offsets) {
  const s = [];
  if (cfg.port) s.push(`echo @@PORT@@; if nc -z -w3 127.0.0.1 ${+cfg.port} >/dev/null 2>&1 || bash -c '</dev/tcp/127.0.0.1/${+cfg.port}' >/dev/null 2>&1; then echo open; else echo closed; fi`);
  if (cfg.http) s.push(`b=$(curl -s -m10 -w '\\n%{http_code}' ${shq(cfg.http.url)} 2>/dev/null); echo @@HTTP@@; echo "$b" | tail -n 1; echo @@BODY@@; echo "$b" | sed '$d' | head -c 4096`);
  if (cfg.versionCmd) s.push(`echo @@VERSION@@; ( ${cfg.versionCmd} ) 2>&1 | head -n 20`);
  // ponytail: drop our own shell and its parent from the count (their command line contains the pattern)
  for (const p of cfg.processes) s.push(`echo @@PROC:${p.id}@@; pgrep -f -- ${shq(p.cmdMatch)} | grep -vx -e $$ -e $PPID | wc -l`);
  // Services: 'running' or the manager's own word (inactive, failed, stopped…). systemd, then SysV service, then launchd.
  for (const v of cfg.services || []) s.push(`echo @@SVC:${v.id}@@; n=${shq(v.service)}; if command -v systemctl >/dev/null 2>&1; then st=$(systemctl is-active -- "$n" 2>/dev/null); [ "$st" = active ] && st=running; echo "\${st:-unknown}"
elif command -v launchctl >/dev/null 2>&1; then launchctl list 2>/dev/null | awk -v n="$n" '$3==n{f=1; print ($1!="-"?"running":"stopped")} END{if(!f)print "not found"}'
elif command -v service >/dev/null 2>&1; then service "$n" status >/dev/null 2>&1 && echo running || echo stopped; else echo unknown; fi`);
  for (const l of cfg.logs) {
    const o = offOf(offsets, l.path);
    s.push(`f=${shq(l.path)}; echo @@LOG:${l.id}@@; s=$(stat -c %s "$f" 2>/dev/null || stat -f %z "$f" 2>/dev/null)
if [ -n "$s" ]; then o=${o ?? '$s'}; [ "$s" -lt "$o" ] && o=0; echo "SIZE $s"${l.alert?.pattern ? `; tail -c +$((o+1)) "$f" | grep -E -m20 -- ${shq(l.alert.pattern)}` : ''}; fi`);
  }
  return s.join('\n') + '\ntrue\n'; // grep with no match must not make the whole script fail
}

function windowsScript(cfg, offsets) {
  const s = ["$ErrorActionPreference='SilentlyContinue'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8"];
  if (cfg.port) s.push(`'@@PORT@@'; if ((Test-NetConnection -ComputerName 127.0.0.1 -Port ${+cfg.port} -WarningAction SilentlyContinue).TcpTestSucceeded) {'open'} else {'closed'}`);
  if (cfg.http) s.push(`$b=''; try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Uri ${psq(cfg.http.url)}; $c=[int]$r.StatusCode; $b="$($r.Content)" } catch { $c = if ($_.Exception.Response) {[int]$_.Exception.Response.StatusCode} else {0} }
'@@HTTP@@'; $c; '@@BODY@@'; $b.Substring(0, [Math]::Min(4096, $b.Length))`);
  if (cfg.versionCmd) s.push(`'@@VERSION@@'; cmd /c ${psq(cfg.versionCmd)} 2>&1 | Select-Object -First 20`);
  for (const p of cfg.processes) s.push(`'@@PROC:${p.id}@@'; @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match ${psq(p.cmdMatch)} -and $_.ProcessId -ne $PID }).Count`);
  for (const v of cfg.services || []) s.push(`'@@SVC:${v.id}@@'; $sv = Get-Service -Name ${psq(v.service)} -ErrorAction SilentlyContinue; if ($sv) { "$($sv.Status)".ToLower() } else { 'not found' }`);
  for (const l of cfg.logs) {
    const o = offOf(offsets, l.path);
    s.push(`'@@LOG:${l.id}@@'; $i = Get-Item -LiteralPath ${psq(l.path)}; if ($i) { $s = $i.Length; $o = ${o ?? '$s'}; if ($s -lt $o) { $o = 0 }; "SIZE $s"${l.alert?.pattern ? `
  if ($s -gt $o) { $fs = [IO.File]::Open($i.FullName, 'Open', 'Read', 'ReadWrite'); [void]$fs.Seek($o, 0); $sr = New-Object IO.StreamReader($fs); $t = $sr.ReadToEnd(); $sr.Close()
    $t -split "\`r?\`n" | Select-String -Pattern ${psq(l.alert.pattern)} | Select-Object -First 20 | ForEach-Object { $_.Line } }` : ''} }`);
  }
  return s.join('\n') + '\n';
}
// PowerShell source for 'windows' (caller encodes it, see winlogs.js psCommand); POSIX sh otherwise.
const checkScript = (cfg, offsets, os) => (os === 'windows' ? windowsScript : posixScript)(cfg, offsets);

// ---- parse ----
function parseCheck(out, cfg) {
  const sec = {};
  let cur = null;
  for (const l of String(out).split('\n')) {
    const m = l.match(/^@@(.+)@@\r?$/);
    if (m) sec[cur = m[1]] = [];
    else if (cur) sec[cur].push(l.replace(/\r$/, ''));
  }
  const txt = k => (sec[k] || []).join('\n');
  const r = { port: sec.PORT ? txt('PORT').trim() === 'open' : null, httpCode: null, httpOk: null, version: null, processes: {}, logHits: [], offsets: {} };
  if (sec.HTTP) {
    r.httpCode = parseInt(txt('HTTP'), 10) || 0;
    const { expectCode = 200, expectBody } = cfg.http || {};
    r.httpOk = r.httpCode === +expectCode && (!expectBody || new RegExp(expectBody).test(txt('BODY')));
  }
  const vt = cfg.versionCmd ? txt('VERSION') : txt('BODY');
  if (vt.trim()) {
    const m = cfg.versionRegex ? vt.match(new RegExp(cfg.versionRegex)) : [vt.trim().split('\n')[0]];
    r.version = m ? (m[1] ?? m[0]) : null;
  }
  for (const p of cfg.processes) if (sec['PROC:' + p.id]) r.processes[p.id] = parseInt(txt('PROC:' + p.id), 10) || 0;
  r.services = {};
  for (const v of cfg.services || []) if (sec['SVC:' + v.id]) r.services[v.id] = txt('SVC:' + v.id).trim().split('\n')[0] || 'unknown';
  for (const l of cfg.logs) {
    const [size, ...hits] = (sec['LOG:' + l.id] || []).filter(Boolean);
    const n = parseInt(String(size || '').replace('SIZE ', ''), 10);
    if (!(n >= 0)) continue;
    r.offsets[l.path] = n;
    if (hits.length) r.logHits.push({ logId: l.id, name: l.name, level: l.alert?.level || 'error', lines: hits });
  }
  return r;
}

// ---- evaluate: status + events on transitions only (plus one per log with hits) ----
function evaluate(prev, r, cfg) {
  const cnt = p => r.processes[p.id] ?? 0;
  const lowProcs = cfg.processes.filter(p => cnt(p) < p.min);
  const svc = v => r.services?.[v.id] ?? 'unknown', downSvcs = (cfg.services || []).filter(v => svc(v) !== 'running');
  const status = r.port === false || lowProcs.length || downSvcs.length ? 'down' : r.httpOk === false ? 'degraded' : 'up';
  const info = {
    status, path: cfg.path, port: r.port, httpCode: r.httpCode, version: r.version,
    processes: Object.fromEntries(cfg.processes.map(p => [p.name, cnt(p)])), services: Object.fromEntries((cfg.services || []).map(v => [v.name, svc(v)])), logOffset: r.offsets, at: Date.now(),
  };
  const events = [];
  const why = [r.port === false && `port ${cfg.port} closed`, ...lowProcs.map(p => `${p.name}: ${cnt(p)}/${p.min}`), ...downSvcs.map(v => `service ${v.name} ${svc(v)}`), r.httpOk === false && `HTTP ${r.httpCode}`].filter(Boolean).join(', ');
  if (prev ? prev.status !== status : status !== 'up')
    events.push({ level: { down: 'error', degraded: 'warn', up: 'info' }[status], title: status === 'up' ? 'Recovered' : `Status: ${status}`, body: why || 'All checks pass' });
  if (prev?.version && r.version && prev.version !== r.version) events.push({ level: 'info', title: 'Version changed', body: `${prev.version} → ${r.version}` });
  for (const p of cfg.processes) {
    const was = prev?.processes?.[p.name];
    if (was == null || (was >= p.min) === (cnt(p) >= p.min)) continue;
    events.push(cnt(p) < p.min ? { level: 'error', title: `Process ${p.name} down`, body: `${cnt(p)} running, need ${p.min}` } : { level: 'info', title: `Process ${p.name} recovered`, body: `${cnt(p)} running` });
  }
  for (const v of cfg.services || []) {
    const was = prev?.services?.[v.name];
    if (was == null || (was === 'running') === (svc(v) === 'running')) continue;
    events.push(svc(v) === 'running' ? { level: 'info', title: `Service ${v.name} running`, body: `was ${was}` } : { level: 'error', title: `Service ${v.name} ${svc(v)}`, body: `was ${was}` });
  }
  for (const h of r.logHits) events.push({ level: h.level, title: `${h.name}: ${h.lines.length} match${h.lines.length > 1 ? 'es' : ''}`, body: h.lines.join('\n') });
  return { info, events };
}

// ---- assign rules: servers picked by criteria (an App Assign Set's "automatic" servers) ----
// rules = { when: [OS targets], names: [{ mode: 'contains'|'exact', value }], ips: ['10.0.0.5', '10.0.0.0/24', '10.0.0.10-10.0.0.40'] }.
// Each filled category must match (AND); inside a category any entry may match (OR). No filled category = matches nothing.
const ip4 = s => { const p = String(s).trim().split('.'); return p.length === 4 && p.every(x => /^\d{1,3}$/.test(x) && +x < 256) ? p.reduce((n, x) => n * 256 + +x, 0) : null; };
function ipMatch(rule, host) {
  const r = String(rule).trim(), h = String(host || '').trim();
  if (!r) return false;
  const n = ip4(h);
  if (r.includes('/')) { // CIDR
    const [base, bits] = r.split('/'), b = ip4(base), k = +bits;
    if (n == null || b == null || !(k >= 0 && k <= 32)) return false;
    const size = 2 ** (32 - k);
    return Math.floor(n / size) === Math.floor(b / size);
  }
  if (r.includes('-')) { // range a-b (b may be just the last octet: 10.0.0.10-40)
    const [x, y] = r.split('-').map(t => t.trim()), lo = ip4(x);
    const hi = ip4(y) ?? (lo != null && /^\d{1,3}$/.test(y) ? ip4(x.replace(/\d+$/, y)) : null);
    return n != null && lo != null && hi != null && n >= Math.min(lo, hi) && n <= Math.max(lo, hi);
  }
  return r.toLowerCase() === h.toLowerCase(); // one IP (or host name)
}
function ruleMatch(rules, server) {
  if (!rules || !server) return false;
  const names = (rules.names || []).filter(x => String(x.value || '').trim()), ips = (rules.ips || []).filter(x => String(x).trim());
  const os = rules.when?.length ? rules.when : null;
  if (!os && !names.length && !ips.length) return false;
  const nm = String(server.name || '').toLowerCase();
  return (!os || appliesTo(os, { os: server.os || '', osFlavor: server.osFlavor || '', osLike: server.osLike || '', osVersion: server.osVersion || '' }))
    && (!names.length || names.some(x => (x.mode === 'exact' ? nm === x.value.trim().toLowerCase() : nm.includes(x.value.trim().toLowerCase()))))
    && (!ips.length || ips.some(r => ipMatch(r, server.host)));
}
// Servers of an assign set: its own / its list's, plus every SSH server its rules match.
const assignedIds = (doc, a, servers) => [...new Set([
  ...((a.listId ? (doc.lists || []).find(l => l.id === a.listId)?.serverIds : a.serverIds) || []),
  ...servers.filter(s => s.type !== 'rdp' && ruleMatch(a.rules, s)).map(s => s.id),
])];

// Live tails: the alert level if the line matches, else null.
const matchLine = (line, alert) => { try { return alert?.pattern && new RegExp(alert.pattern).test(line) ? alert.level || 'error' : null; } catch { return null; } };

module.exports = { ipMatch, ruleMatch, assignedIds, KNOWN_OS, appliesTo, pick, osFactsCmd, osFactsWinCmd, parseOsFacts, resolve, checkScript, parseCheck, evaluate, matchLine };
