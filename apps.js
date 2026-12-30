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

// A log's path rows are folders: the log's name is the file in it.
function logFile(dir, name) {
  if (!dir || !name || /^eventlog:/i.test(dir)) return dir; // Windows event logs have no folder
  const d = dir.replace(/[\\/]+$/, '');
  if (d.split(/[\\/]/).pop() === name) return d; // saved when the field still took the whole file path
  return d + (d.includes('\\') ? '\\' : '/') + name;
}
// ---- Windows registry ----
const HIVES = { HKLM: 'HKEY_LOCAL_MACHINE', HKCU: 'HKEY_CURRENT_USER', HKCR: 'HKEY_CLASSES_ROOT', HKU: 'HKEY_USERS', HKCC: 'HKEY_CURRENT_CONFIG' };
// Accepts what people paste: "Computer\HKEY_…" (regedit's Copy), "HKLM\…", "HKLM:\…".
const regPath = p => String(p || '').trim().replace(/^Computer\\/i, '').replace(/^(HK[A-Z]{1,2}):?(?=\\|$)/i, (m, h) => HIVES[h.toUpperCase()] || m).replace(/\\+$/, '');
// The value name "(Default)" is the key's unnamed value.
const regName = n => (/^\(default\)$/i.test(n) ? '' : n);
function regOk(v, have) {
  if (!v.op) return true;
  if (have == null) return false;
  if (v.op === 'exists') return true;
  if (v.op === 'eq' || v.op === 'ne') return (have.toLowerCase() === v.expect.toLowerCase()) === (v.op === 'eq');
  if (v.op === 'contains') return have.toLowerCase().includes(v.expect.toLowerCase());
  if (v.op === 'regex') { try { return new RegExp(v.expect, 'i').test(have); } catch { return false; } }
  if (!/^\d+(\.\d+)*$/.test(have)) return false; // >= and <=: numbers and dotted versions
  return v.op === 'gte' ? cmpVer(have, v.expect) >= 0 : cmpVer(have, v.expect) <= 0;
}
// One entry's answer -> rows. No value names = show everything under the key (values and subkey names).
function regResult(g, raw) {
  const all = raw?.values || {}, lower = Object.fromEntries(Object.entries(all).map(([k, x]) => [k.toLowerCase(), x]));
  const rows = g.values.length
    ? g.values.map(v => { const have = lower[regName(v.value).toLowerCase()] ?? null; return { name: v.value, alias: v.alias, value: have, op: v.op, expect: v.expect, ok: regOk(v, have) }; })
    : Object.entries(all).map(([n, value]) => ({ name: n || '(Default)', value, op: '', expect: '', ok: true }));
  return { name: g.name, alias: g.alias, key: g.key, found: !!raw?.found, rows, subkeys: g.values.length ? [] : raw?.subkeys || [] };
}
const REG_OPS = { exists: 'exists', eq: '=', ne: '≠', contains: 'contains', regex: 'matches', gte: '≥', lte: '≤' };
const regWhy = x => `${x.g}: ${x.alias || x.name} ${x.value == null ? 'is missing' : `is "${x.value}"`}${x.op === 'exists' ? '' : `, expected ${REG_OPS[x.op]} ${x.expect}`}`;
const regChecks = list => (list || []).flatMap(g => g.rows.filter(x => x.op).map(x => ({ ...x, g: g.name, id: `${g.key}/${x.name}/${x.op}/${x.expect}` })));

// The application's name and its version are found the same way, each from its own sources: command, reg (registry),
// file (conf file) and url. A source is an ordered list of rows {when, value, regex}: one per OS where needed.
// upgradeSources brings the earlier shapes to that one (a shared command regex, one object per source).
function upgradeSources(v) {
  if (!v) return v;
  const n = { ...v }, list = x => (typeof x === 'string' ? (x ? [{ value: x }] : []) : x);
  const withRx = (rows, rx) => rows.map(r => (rx && !r.regex ? { ...r, regex: rx } : r));
  if (v.command) {
    n.command = list(v.command);
    if (v.regex && n.command.length) { n.command = withRx(n.command, v.regex); delete n.regex; } // left: the HTTP body's regex
  }
  const { reg, file, url } = v;
  if (reg && !Array.isArray(reg)) n.reg = reg.key ? [{ value: [reg.key, reg.value].filter(Boolean).join('\\'), ...(reg.regex ? { regex: reg.regex } : {}) }] : [];
  if (file && !Array.isArray(file)) n.file = withRx(list(file.path) || [], file.regex);
  if (url && !Array.isArray(url)) n.url = url.url ? [{ value: url.url, ...(url.regex ? { regex: url.regex } : {}) }] : [];
  return n;
}
const upgradeType = t => ({ ...t, ...(t.version ? { version: upgradeSources(t.version) } : {}), ...(t.appName ? { appName: upgradeSources(t.appName) } : {}) });
// p is the config key prefix: versionCmd / nameCmd, versionReg / nameReg, ... Each source takes its first row for this OS.
function sourcesOf(raw, p, sys, sub) {
  const v = upgradeSources(raw) || {};
  const row = l => l?.find(e => String(e.value || '').trim() && appliesTo(e.when, sys));
  const cmd = row(v.command), reg = sys?.os === 'windows' ? row(v.reg) : null, file = row(v.file), url = row(v.url);
  const out = { [`${p}Cmd`]: sub(cmd?.value) || null, [`${p}Regex`]: cmd?.regex || v.regex || null };
  if (reg) out[`${p}Reg`] = { key: regPath(reg.value), regex: reg.regex || null };
  if (file) out[`${p}File`] = { path: sub(file.value.trim()), regex: file.regex || null };
  if (url) out[`${p}Url`] = { url: url.value.trim(), regex: url.regex || null };
  return out;
}
// [config key prefix, section marker prefix]
const SOURCES = [['version', 'V', 'VERSION'], ['name', 'N', 'NAME']];
// Which value of a registry key is the version / the name: these first, then any value with the word in its name.
const REG_PICK = { version: ['version', 'displayversion', 'productversion', 'currentversion'], name: ['displayname', 'productname', 'name'] };
// all / leaf: RegKey's answers for the path as a key, and for its last part as a value of the key above.
function regFrom(p, all, leaf) {
  if (!all?.found) return Object.values(leaf?.values || {})[0] ?? null; // the path ends with a value name
  const values = Object.fromEntries(Object.entries(all.values).map(([k, x]) => [k.toLowerCase(), x]));
  const like = Object.keys(values).sort().find(k => k.includes(p) && (p !== 'version' || /\d/.test(values[k])));
  return values[REG_PICK[p].find(n => values[n] != null) ?? like ?? ''] ?? null; // '' = (Default)
}

// ---- resolve: type + app overrides -> flat config for one server's OS ----
function resolve(app, type, sys) {
  const c = { ...type, ...app.overrides };
  const path = pick(c.path, sys) ?? '';
  const sub = s => (s == null ? s : String(s).replaceAll('{app}', path));
  return {
    path, port: c.port || null, http: c.http?.url ? c.http : null,
    ...sourcesOf(c.version, 'version', sys, sub),
    ...sourcesOf(c.appName, 'name', sys, sub),
    osName: pick(c.osName, sys) || null, // name as listed in Inventory (Apps, then Packages)
    logs: (c.logs || []).filter(l => appliesTo(l.when, sys)).map(l => ({ id: l.id, name: l.name, path: logFile(sub(pick(l.path, sys)), l.name), mode: l.mode || 'none', alert: l.alert || null })).filter(l => l.path),
    processes: (c.processes || []).filter(p => appliesTo(p.when, sys) && p.cmdMatch).map(p => ({ id: p.id, name: p.name, cmdMatch: p.cmdMatch, min: p.min ?? 1 })),
    services: (c.services || []).filter(v => appliesTo(v.when, sys) && v.service).map(v => ({ id: v.id, name: v.name || v.service, service: v.service })),
    registry: sys?.os !== 'windows' ? [] : (c.registry || []).map(g => ({ id: g.id, name: g.name || regPath(g.key).split('\\').pop(), alias: g.name || '', key: regPath(g.key),
      values: (g.values || []).filter(v => String(v.value || '').trim()).map(v => ({ value: v.value.trim(), alias: String(v.alias || '').trim(), op: v.op || '', expect: String(v.expect ?? '').trim() })) })).filter(g => g.key),
  };
}

// ---- check scripts: sections delimited by @@NAME@@ lines ----
const psq = s => `'${String(s).replace(/'/g, "''")}'`;
const offOf = (offsets, path) => Number.isFinite(offsets?.[path]) ? offsets[path] : null; // null = first check: start at the end

function posixScript(cfg, offsets) {
  const s = [];
  if (cfg.port) s.push(`echo @@PORT@@; if nc -z -w3 127.0.0.1 ${+cfg.port} >/dev/null 2>&1 || bash -c '</dev/tcp/127.0.0.1/${+cfg.port}' >/dev/null 2>&1; then echo open; else echo closed; fi`);
  if (cfg.http) s.push(`b=$(curl -s -m10 -w '\\n%{http_code}' ${shq(cfg.http.url)} 2>/dev/null); echo @@HTTP@@; echo "$b" | tail -n 1; echo @@BODY@@; echo "$b" | sed '$d' | head -c 4096`);
  for (const [p, m, cmd] of SOURCES) {
    if (cfg[`${p}Cmd`]) s.push(`echo @@${cmd}@@; ( ${cfg[`${p}Cmd`]} ) 2>&1 | head -n 20`);
    if (cfg[`${p}File`]) s.push(`echo @@${m}FILE@@; head -c 65536 ${shq(cfg[`${p}File`].path)} 2>/dev/null; echo`);
    if (cfg[`${p}Url`]) s.push(`echo @@${m}URL@@; curl -s -m10 ${shq(cfg[`${p}Url`].url)} 2>/dev/null | head -c 65536; echo`);
  }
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
  for (const [p, m, cmd] of SOURCES) {
    if (cfg[`${p}Cmd`]) s.push(`'@@${cmd}@@'; cmd /c ${psq(cfg[`${p}Cmd`])} 2>&1 | Select-Object -First 20`);
    if (cfg[`${p}File`]) s.push(`'@@${m}FILE@@'; (Get-Content -LiteralPath ${psq(cfg[`${p}File`].path)} -TotalCount 1000) -join [char]10`);
    if (cfg[`${p}Url`]) s.push(`'@@${m}URL@@'; try { "$((Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Uri ${psq(cfg[`${p}Url`].url)}).Content)" } catch {}`);
  }
  for (const p of cfg.processes) s.push(`'@@PROC:${p.id}@@'; @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match ${psq(p.cmdMatch)} -and $_.ProcessId -ne $PID }).Count`);
  for (const v of cfg.services || []) s.push(`'@@SVC:${v.id}@@'; $sv = Get-Service -Name ${psq(v.service)} -ErrorAction SilentlyContinue; if ($sv) { "$($sv.Status)".ToLower() } else { 'not found' }`);
  // One JSON line per key: the asked values, or ($n empty) all values and subkey names.
  // A function once, then a short call per key: Windows limits the command line. ponytail: 100 values / subkeys, 500 characters a value.
  if (cfg.registry?.length || cfg.versionReg || cfg.nameReg) s.push(`function RegKey($p, $n) { $k = Get-Item -LiteralPath "Registry::$p"; $v=@{}; $sk=@()
if ($k) { if ($null -eq $n) { $n = @($k.GetValueNames() | Select-Object -First 100); $sk = @($k.GetSubKeyNames() | Select-Object -First 100) }
foreach ($i in $n) { $x = $k.GetValue($i, $null, 'DoNotExpandEnvironmentNames'); if ($null -ne $x) { $t = if ($x -is [byte[]]) { @($x | ForEach-Object { $_.ToString('x2') }) -join ' ' } else { @($x) -join ' ' }; $v[$i] = $t.Substring(0, [Math]::Min(500, $t.Length)) } } }
@{found=[bool]$k; values=$v; subkeys=$sk} | ConvertTo-Json -Compress }`);
  // Ask the path both ways: as a key (all its values) and as "key above + value name".
  for (const [p, m] of SOURCES) {
    const r = cfg[`${p}Reg`], i = r ? r.key.lastIndexOf('\\') : -1;
    if (r) s.push(`'@@${m}REG@@'; RegKey ${psq(r.key)}`);
    if (i > 0) s.push(`'@@${m}REGP@@'; RegKey ${psq(r.key.slice(0, i))} @(${psq(regName(r.key.slice(i + 1)))})`);
  }
  for (const g of cfg.registry || []) s.push(`'@@REG:${g.id}@@'; RegKey ${psq(g.key)}${g.values.length ? ` @(${g.values.map(v => psq(regName(v.value))).join(',')})` : ''}`);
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
  // Text of a source -> the regex's group (or whole match); without a regex the first line.
  const grab = (text, re) => {
    if (!text.trim()) return null;
    if (!re) return text.trim().split('\n')[0].trim();
    try { const m = text.match(new RegExp(re, 'm')); return m ? (m[1] ?? m[0]) : null; } catch { return null; }
  };
  // The first source that answers wins: command, registry, conf file, URL. No source but a regex: the HTTP check's body.
  // Nothing defined: nothing found.
  const find = (p, m, cmd) => {
    const found = [], regex = cfg[`${p}Regex`], reg = cfg[`${p}Reg`];
    if (cfg[`${p}Cmd`]) found.push(grab(txt(cmd), regex));
    if (reg) {
      const json = sect => { try { return JSON.parse(txt(sect).trim()); } catch { return null; /* no answer */ } };
      found.push(grab(String(regFrom(p, json(`${m}REG`), json(`${m}REGP`)) ?? ''), reg.regex));
    }
    for (const [src, sect] of [[cfg[`${p}File`], `${m}FILE`], [cfg[`${p}Url`], `${m}URL`]]) if (src) found.push(grab(txt(sect), src.regex));
    if (!found.length && regex) found.push(grab(txt('BODY'), regex));
    return found.find(Boolean) ?? null;
  };
  r.version = find(...SOURCES[0]);
  const appName = find(...SOURCES[1]);
  if (appName) r.appName = appName;
  for (const p of cfg.processes) if (sec['PROC:' + p.id]) r.processes[p.id] = parseInt(txt('PROC:' + p.id), 10) || 0;
  r.services = {};
  for (const v of cfg.services || []) if (sec['SVC:' + v.id]) r.services[v.id] = txt('SVC:' + v.id).trim().split('\n')[0] || 'unknown';
  r.registry = (cfg.registry || []).filter(g => sec['REG:' + g.id]).map(g => {
    let raw = null; try { raw = JSON.parse(txt('REG:' + g.id).trim()); } catch { /* no answer: shown as not found */ }
    return regResult(g, raw);
  });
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
  const checks = regChecks(r.registry), badReg = checks.filter(x => !x.ok);
  const status = r.port === false || lowProcs.length || downSvcs.length ? 'down' : r.httpOk === false || badReg.length ? 'degraded' : 'up';
  const info = {
    status, path: cfg.path, port: r.port, httpCode: r.httpCode, version: r.version,
    processes: Object.fromEntries(cfg.processes.map(p => [p.name, cnt(p)])), services: Object.fromEntries((cfg.services || []).map(v => [v.name, svc(v)])), logOffset: r.offsets, at: Date.now(),
    ...(r.registry?.length ? { registry: r.registry } : {}),
    ...(r.appName ? { appName: r.appName } : {}),
  };
  const events = [];
  const why = [r.port === false && `port ${cfg.port} closed`, ...lowProcs.map(p => `${p.name}: ${cnt(p)}/${p.min}`), ...downSvcs.map(v => `service ${v.name} ${svc(v)}`), r.httpOk === false && `HTTP ${r.httpCode}`, ...badReg.map(regWhy)].filter(Boolean).join(', ');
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
  const before = new Map(regChecks(prev?.registry).map(x => [x.id, x.ok]));
  for (const x of checks) {
    if (!before.has(x.id) || before.get(x.id) === x.ok) continue;
    events.push(x.ok ? { level: 'info', title: `Registry ${x.alias || x.name} OK`, body: `${x.g}: ${x.value}` } : { level: 'warn', title: `Registry ${x.alias || x.name}`, body: regWhy(x) });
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
// Older files let apps share a "Servers List" (app.listId): each app now holds those servers itself.
function foldLists(doc) {
  const { lists = [], ...rest } = doc;
  return { ...rest, types: rest.types.map(({ listId, ...t }) => (listId ? { ...t, serverIds: lists.find(l => l.id === listId)?.serverIds || [] } : t)) };
}
// Servers of an app: its own, plus every SSH server its rules match.
const assignedIds = (doc, a, servers) => [...new Set([
  ...(a.serverIds || []),
  ...servers.filter(s => s.type !== 'rdp' && ruleMatch(a.rules, s)).map(s => s.id),
])];

// Live tails: the alert level if the line matches, else null.
const matchLine = (line, alert) => { try { return alert?.pattern && new RegExp(alert.pattern).test(line) ? alert.level || 'error' : null; } catch { return null; } };

// ---- export / import file ----
// Bump FILE_FORMAT when the shape of a definition changes, and upgrade older files in readAppsFile.
const FILE_TYPE = 'eranterm-applications', FILE_FORMAT = 1;
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isList = v => Array.isArray(v) && v.every(isObj);
const isRows = v => typeof v === 'string' || isList(v);
// What a definition may hold. Servers (serverIds / listId) belong to one installation, so they are not listed.
const FIELDS = {
  name: v => typeof v === 'string', intervalSec: v => v === '' || Number.isFinite(v), port: v => v === '' || Number.isFinite(v),
  path: isRows, osName: isRows, http: isObj, appName: isObj, version: isObj,
  logs: isList, processes: isList, services: isList, registry: isList,
  rules: v => isObj(v) && ['names', 'when'].every(k => v[k] === undefined || isList(v[k])) && (v.ips === undefined || (Array.isArray(v.ips) && v.ips.every(x => typeof x === 'string'))),
};
const LOCAL_FIELDS = ['id', 'serverIds', 'listId', 'matched', 'familyId'];
const portable = t => Object.fromEntries(Object.entries(t).filter(([k]) => k in FIELDS));
const appsFile = types => ({ type: FILE_TYPE, format: FILE_FORMAT, applications: types.map(portable) });
// -> { types, newer, dropped }. newer / dropped mean something would be lost: ask before importing.
// A plain applications.json ({ types }) is the older layout and converts silently.
function readAppsFile(text) {
  let data;
  try { data = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { throw new Error('This file is not valid JSON.'); }
  const ours = data?.type === FILE_TYPE, list = ours ? data.applications : data?.types;
  if (!isList(list) || !list.length) throw new Error('This is not an EranTerm applications file, or it holds no applications.');
  const dropped = new Set();
  const types = list.map(t => {
    for (const [k, v] of Object.entries(t)) {
      if (LOCAL_FIELDS.includes(k)) continue;
      if (!FIELDS[k]) dropped.add(k);
      else if (!FIELDS[k](v)) throw new Error(`The file is damaged: "${k}" of "${t.name}" has the wrong form.`);
    }
    if (!String(t.name || '').trim()) throw new Error('The file is damaged: an application has no name.');
    return upgradeType(portable(t));
  });
  return { types, newer: ours && !(data.format <= FILE_FORMAT), dropped: [...dropped] };
}
// Commands the application runs on its servers (shown before an import that assigns servers by itself).
const commandsOf = t => [t.appName, t.version].flatMap(v => (typeof v?.command === 'string' ? [v.command] : (v?.command || []).map(r => r.value))).filter(Boolean);
const hasRules = r => !!(r?.when?.length || r?.names?.length || r?.ips?.length);
// Nothing existing is overwritten: an identical definition is skipped, a different one with a taken name is renamed.
const sig = v => JSON.stringify(v, (_k, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
function mergeTypes(have, incoming, newId) {
  const all = [...have], added = [];
  const find = n => all.find(t => String(t.name).toLowerCase() === n.toLowerCase());
  for (const t of incoming) {
    let name = t.name, same = false, hit;
    for (let i = 1; !same && (hit = find(name)); i++) {
      same = sig(portable(upgradeType(hit))) === sig({ ...t, name: hit.name });
      if (!same) name = `${t.name} (imported${i > 1 ? ` ${i}` : ''})`;
    }
    if (same) continue;
    const n = { ...t, name, id: newId(), serverIds: [] };
    all.push(n); added.push(n);
  }
  return { types: all, added: added.length, skipped: incoming.length - added.length };
}

module.exports = { foldLists, appsFile, readAppsFile, mergeTypes, commandsOf, hasRules, upgradeType, ipMatch, ruleMatch, assignedIds, KNOWN_OS, appliesTo, pick, osFactsCmd, osFactsWinCmd, parseOsFacts, resolve, checkScript, parseCheck, evaluate, matchLine };
