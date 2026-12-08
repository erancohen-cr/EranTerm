// Inventory: what a server has (capacity and mounts, processes, … more sections later).
// One SSH exec per section, nothing installed on the server, no sudo.
// Linux/macOS: sh printing tagged lines. Windows: PowerShell printing JSON (sent -EncodedCommand, see winlogs.js).
// Each section returns { summary: [{label, v, t}], cols: [{k, label, t}], rows: [{…}] }; t = how the UI formats a value
// ('bytes' | 'pct' | 'dur' | 'num' | text when absent). Counter tiles the UI can filter by carry either all: true (the
// total: click shows every row) or q: [[column, regex], …] (click shows the rows where every column matches).
const { psCommand, psQuote } = require('./winlogs');

const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lines = out => String(out || '').split('\n').map(l => l.replace(/\r$/, ''));
const tagged = (out, tag) => lines(out).filter(l => l.startsWith(tag + ' ')).map(l => l.slice(tag.length + 1));
const num = x => (x === '' || x == null || !Number.isFinite(Number(x)) ? null : Number(x));
// PowerShell's ConvertTo-Json gives a bare object for one item and nothing for none.
function psJson(out) {
  const s = String(out || '').trim();
  const i = s.search(/[[{]/);
  return i < 0 ? null : JSON.parse(s.slice(i));
}
const arr = x => (x == null ? [] : Array.isArray(x) ? x : [x]);
// ps etime: [[dd-]hh:]mm:ss → seconds
function etimeSec(s) {
  const m = String(s).match(/^(?:(\d+)-)?([\d:]+)$/);
  if (!m) return null;
  return m[2].split(':').map(Number).reduce((a, n) => a * 60 + n, 0) + Number(m[1] || 0) * 86400;
}

// ---------- Capacity and mounts ----------
const SKIP_FS = /^(devfs|autofs|nullfs|proc|sysfs|cgroup2?|tmpfs|devtmpfs|squashfs|overlay|efivarfs)$/;
function disk(fs, type, totalK, usedK, freeK, mount) {
  const [total, used, free] = [totalK, usedK, freeK].map(k => Number(k) * 1024);
  return { mount, fs, type, total, used, free, pct: used + free ? Math.round((used / (used + free)) * 100) : null };
}
const CAP_COLS = [
  { k: 'mount', label: 'Mounted on' }, { k: 'fs', label: 'Device' }, { k: 'type', label: 'Type' },
  { k: 'total', label: 'Size', t: 'bytes' }, { k: 'used', label: 'Used', t: 'bytes' }, { k: 'free', label: 'Free', t: 'bytes' },
  { k: 'pct', label: 'Use %', t: 'pct' },
];
const capSummary = ({ cpu, cores, mem, swap }) => [
  { label: 'CPU', v: cpu || null }, { label: 'Cores', v: cores, t: 'num' },
  { label: 'Memory', v: mem, t: 'bytes' }, { label: 'Swap', v: swap, t: 'bytes' },
];

// ponytail: busybox df has no -T/-x, so Alpine-style servers show no mounts; add a plain `df -Pk` fallback if one shows up.
const CAP_UNIX = `echo "CORES $(getconf _NPROCESSORS_ONLN 2>/dev/null)"
if [ "$(uname -s)" = Darwin ]; then
  echo "CPU $(sysctl -n machdep.cpu.brand_string 2>/dev/null)"
  echo "MEM $(sysctl -n hw.memsize)"
  sysctl -n vm.swapusage 2>/dev/null | awk 'function b(x){u=substr(x,length(x));v=x+0;return u=="G"?v*1073741824:u=="M"?v*1048576:u=="K"?v*1024:v} {print "SWAP", b($3)}'
  mount | sed 's/^/MNT /'
  df -kP | tail -n +2 | sed 's/^/DF /'
else
  echo "CPU $( (lscpu 2>/dev/null | sed -n 's/^Model name: *//p'; sed -n 's/^model name[^:]*: *//p' /proc/cpuinfo) | head -n 1)"
  awk '/^MemTotal:/{print "MEM", $2*1024} /^SwapTotal:/{print "SWAP", $2*1024}' /proc/meminfo
  df -PTk -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null | tail -n +2 | sed 's/^/DFT /'
fi`;

function parseCapUnix(out) {
  const one = t => (tagged(out, t)[0] || '').trim();
  // macOS df has no type column: take it from `mount` ("/dev/disk3s1 on / (apfs, local, …)")
  const types = new Map(tagged(out, 'MNT').map(l => l.match(/^.+? on (.+) \(([^,)]+)/)).filter(Boolean).map(m => [m[1], m[2]]));
  const rows = [];
  for (const l of tagged(out, 'DFT')) {
    const m = l.match(/^(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(.+)$/);
    if (m) rows.push(disk(m[1], m[2], m[3], m[4], m[5], m[6]));
  }
  for (const l of tagged(out, 'DF')) {
    const m = l.match(/^(.+?)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(.+)$/);
    if (m) rows.push(disk(m[1], types.get(m[5]) || '', m[2], m[3], m[4], m[5]));
  }
  return {
    summary: capSummary({ cpu: one('CPU'), cores: num(one('CORES')), mem: num(one('MEM')), swap: num(one('SWAP')) }),
    cols: CAP_COLS,
    rows: rows.filter(r => r.total > 0 && !SKIP_FS.test(r.type)),
  };
}

// .NET DriveInfo and the registry instead of Win32_LogicalDisk / Win32_Processor: those WMI classes can take tens of seconds.
const CAP_WIN = `$pf = (Get-CimInstance Win32_PageFileUsage | Measure-Object AllocatedBaseSize -Sum).Sum
$kind = @{ Fixed = 'Local'; CDRom = 'CD/DVD'; Ram = 'RAM disk' }
[pscustomobject]@{
  cpu = (Get-ItemProperty 'HKLM:\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0').ProcessorNameString
  cores = [Environment]::ProcessorCount; mem = [int64](Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory; swap = [int64]$pf * 1MB
  disks = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.TotalSize } | ForEach-Object {
    $t = "$($_.DriveType)"; if ($kind[$t]) { $t = $kind[$t] }
    [pscustomobject]@{ mount = $_.Name; fs = $_.VolumeLabel; type = "$($_.DriveFormat) · $t"; total = [int64]$_.TotalSize; free = [int64]$_.TotalFreeSpace } })
} | ConvertTo-Json -Depth 3 -Compress`;

function parseCapWin(out) {
  const j = psJson(out) || {};
  return {
    summary: capSummary({ cpu: (j.cpu || '').trim(), cores: num(j.cores), mem: num(j.mem), swap: num(j.swap) || null }),
    cols: CAP_COLS,
    rows: arr(j.disks).map(d => {
      const total = Number(d.total) || 0, free = Number(d.free) || 0;
      return { mount: d.mount, fs: d.fs || '', type: d.type || '', total, used: total - free, free, pct: total ? Math.round(((total - free) / total) * 100) : null };
    }),
  };
}

// ---------- Processes (all of them; Metrics keeps its top-15 with kill) ----------
const PROC_COLS = [
  { k: 'pid', label: 'PID', t: 'id' }, { k: 'name', label: 'Name' }, { k: 'user', label: 'User' }, { k: 'cpu', label: 'CPU %', t: 'pct' },
  { k: 'mem', label: 'Mem %', t: 'pct' }, { k: 'rss', label: 'Memory', t: 'bytes' }, { k: 'age', label: 'Running for', t: 'dur' },
  { k: 'cmd', label: 'Command' },
];
// "=" drops the header. procps cuts user names to 8 chars unless given a width; BSD ps (macOS) has no width syntax.
const PROC_UNIX = `if [ "$(uname -s)" = Darwin ]; then u=user; else u=user:32; fi
ps -eo pid=,$u=,pcpu=,pmem=,rss=,etime=,args= | grep -v ' ps -eo pid=,'`;
// Name from the command line: "[kworker/0:1]" kernel threads, macOS bundles ("…/Google Chrome.app/Contents/MacOS/Google Chrome --x"), else first word's basename.
// ponytail: heuristic, a path with spaces outside an .app bundle shows its first word
function procName(cmd) {
  if (/^\[.*\]$/.test(cmd)) return cmd.slice(1, -1);
  const app = cmd.match(/\.app\/Contents\/MacOS\/(.+?)(?= -|$)/);
  return app ? app[1].split('/').pop() : (cmd.split(/\s/)[0] || '').split(/[\\/]/).pop().replace(/:$/, '');
}
function parseProcUnix(out) {
  const rows = lines(out).map(l => l.trim().match(/^(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
    .map(([, pid, user, cpu, mem, rss, et, cmd]) => ({ pid: +pid, user, cpu: +cpu, mem: +mem, rss: +rss * 1024, age: etimeSec(et), cmd, name: procName(cmd) }));
  return { summary: [{ label: 'Processes', v: rows.length, t: 'num', all: true }], cols: PROC_COLS, rows };
}

// CPU % from the perf counters (per core → divide by cores). Owners need admin (-IncludeUserName); blank without it.
const PROC_WIN = `$cores = (Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors
$memT = (Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize * 1KB
$perf = @{}; Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object { $perf[[int]$_.IDProcess] = $_.PercentProcessorTime }
$own = @{}; try { Get-Process -IncludeUserName -ErrorAction Stop | ForEach-Object { $own[$_.Id] = $_.UserName } } catch {}
$now = Get-Date
@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object {
  $p = [int]$_.ProcessId
  [pscustomobject]@{ pid = $p; user = $own[$p]; cpu = [math]::Round($perf[$p] / $cores, 1); mem = [math]::Round($_.WorkingSetSize / $memT * 100, 1)
    rss = [int64]$_.WorkingSetSize; age = $(if ($_.CreationDate) { [int64]($now - $_.CreationDate).TotalSeconds }); name = $_.Name; cmd = $(if ($_.CommandLine) { $_.CommandLine } else { $_.Name }) }
}) | ConvertTo-Json -Compress`;
function parseProcWin(out) {
  // pid 0 = System Idle Process: its "CPU" is idle time
  const rows = arr(psJson(out)).filter(p => p.pid !== 0).map(p => ({ pid: +p.pid, user: p.user || '', cpu: num(p.cpu), mem: num(p.mem), rss: num(p.rss), age: num(p.age), cmd: p.cmd || '', name: p.name || procName(p.cmd || '') }));
  return { summary: [{ label: 'Processes', v: rows.length, t: 'num', all: true }], cols: PROC_COLS, rows };
}

// ---------- Services ----------
// Linux: systemd (loaded units + unit files, so disabled services that never loaded show too), else SysV `service`.
// macOS: launchd system domain (readable without root) + this user's agents. Columns differ per OS.
const SVC_UNIX = `if [ "$(uname -s)" = Darwin ]; then
  launchctl print system 2>/dev/null | sed -n '/^\tservices = {/,/^\t}/p' | sed 's/^/LS /'
  launchctl list 2>/dev/null | tail -n +2 | sed 's/^/LU /'
elif command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl list-units --type=service --all --no-legend --plain --no-pager 2>/dev/null | sed 's/^/SU /'
  systemctl list-unit-files --type=service --no-legend --no-pager 2>/dev/null | sed 's/^/SF /'
else
  service --status-all 2>&1 | sed 's/^/SV /'
fi`;
const count = (rows, f) => rows.filter(f).length;
function parseSvcUnix(out) {
  const lu = tagged(out, 'LU'), ls = tagged(out, 'LS');
  if (lu.length || ls.length) { // macOS launchd: "pid lastExit label" (pid 0 or "-" = not running)
    const rows = [];
    for (const [tag, domain] of [[ls, 'system'], [lu, 'user']]) {
      for (const l of tag) {
        const m = l.trim().match(/^(-|\d+)\s+(\S+)\s+(\S+)$/);
        if (!m) continue;
        const pid = m[1] === '-' ? 0 : Number(m[1]);
        rows.push({ name: m[3], state: pid ? 'running' : 'stopped', pid: pid || null, exit: m[2] === '-' ? '' : m[2], domain });
      }
    }
    return {
      summary: [{ label: 'Services', v: rows.length, t: 'num', all: true }, { label: 'Running', v: count(rows, r => r.pid), t: 'num', q: [['state', '^running$']] }],
      cols: [{ k: 'name', label: 'Label' }, { k: 'state', label: 'State' }, { k: 'pid', label: 'PID', t: 'id' },
        { k: 'exit', label: 'Last exit' }, { k: 'domain', label: 'Domain' }],
      rows,
    };
  }
  const sv = tagged(out, 'SV');
  if (sv.length) { // SysV: " [ + ]  cron"
    const st = { '+': 'running', '-': 'stopped', '?': 'unknown' };
    const rows = sv.map(l => l.match(/^\s*\[\s*([+?-])\s*\]\s+(.+)$/)).filter(Boolean).map(m => ({ name: m[2].trim(), state: st[m[1]] }));
    return {
      summary: [{ label: 'Services', v: rows.length, t: 'num', all: true }, { label: 'Running', v: count(rows, r => r.state === 'running'), t: 'num', q: [['state', '^running$']] }],
      cols: [{ k: 'name', label: 'Name' }, { k: 'state', label: 'State' }],
      rows,
    };
  }
  // systemd: "UNIT LOAD ACTIVE SUB DESCRIPTION" and "UNIT STATE [PRESET]"
  const files = new Map(tagged(out, 'SF').map(l => l.trim().split(/\s+/)).filter(p => p[1]).map(p => [p[0], p[1]]));
  const rows = [];
  const seen = new Set();
  for (const l of tagged(out, 'SU')) {
    const m = l.trim().match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    if (!m || m[2] === 'not-found') continue; // referenced by something, but no unit file
    seen.add(m[1]);
    rows.push({ name: m[1].replace(/\.service$/, ''), desc: m[5], state: m[3] === 'failed' ? 'failed' : m[4], startup: files.get(m[1]) || '' });
  }
  for (const [unit, st] of files) {
    if (!seen.has(unit) && !unit.includes('@.')) rows.push({ name: unit.replace(/\.service$/, ''), desc: '', state: 'dead', startup: st }); // templates skipped
  }
  return {
    summary: [{ label: 'Services', v: rows.length, t: 'num', all: true }, { label: 'Running', v: count(rows, r => r.state === 'running'), t: 'num', q: [['state', '^running$']] },
      { label: 'Failed', v: count(rows, r => r.state === 'failed'), t: 'num', q: [['state', '^failed$']] }],
    cols: [{ k: 'name', label: 'Name' }, { k: 'desc', label: 'Description' }, { k: 'state', label: 'State' }, { k: 'startup', label: 'Startup' }],
    rows,
  };
}

const SVC_WIN = `@(Get-CimInstance Win32_Service | ForEach-Object {
  [pscustomobject]@{ name = $_.Name; desc = $_.DisplayName; state = $_.State; account = $_.StartName; pid = [int]$_.ProcessId
    startup = $_.StartMode + $(if ($_.DelayedAutoStart) { ' (delayed)' }) }
}) | ConvertTo-Json -Compress`;
function parseSvcWin(out) {
  const rows = arr(psJson(out)).map(s => ({ name: s.name, desc: s.desc || '', state: s.state || '', startup: s.startup || '', account: s.account || '', pid: s.pid || null }));
  return {
    summary: [{ label: 'Services', v: rows.length, t: 'num', all: true }, { label: 'Running', v: count(rows, r => r.state === 'Running'), t: 'num', q: [['state', '^Running$']] },
      { label: 'Auto but stopped', v: count(rows, r => /^Auto/.test(r.startup) && r.state === 'Stopped'), t: 'num', q: [['startup', '^Auto'], ['state', '^Stopped$']] }],
    cols: [{ k: 'name', label: 'Name' }, { k: 'desc', label: 'Display name' }, { k: 'state', label: 'State' }, { k: 'startup', label: 'Startup' },
      { k: 'account', label: 'Account' }, { k: 'pid', label: 'PID', t: 'id' }],
    rows,
  };
}

// ---------- Startup (what starts by itself at boot or login) ----------
const START_COLS = [
  { k: 'name', label: 'Name' }, { k: 'type', label: 'Type' }, { k: 'when', label: 'Starts' },
  { k: 'cmd', label: 'Command' }, { k: 'loc', label: 'Location' }, { k: 'user', label: 'User' },
];
const startSummary = rows => [{ label: 'Items', v: rows.length, t: 'num', all: true },
  { label: 'At boot', v: count(rows, r => /boot/.test(r.when)), t: 'num', q: [['when', 'boot']] },
  { label: 'At login', v: count(rows, r => /login/.test(r.when)), t: 'num', q: [['when', 'login']] }];
// ponytail: macOS Login Items (System Settings) need a GUI session or root (sfltool), so they're not listed.
const START_UNIX = `if [ "$(uname -s)" = Darwin ]; then
  for f in /Library/LaunchDaemons/*.plist /Library/LaunchAgents/*.plist "$HOME"/Library/LaunchAgents/*.plist; do
    [ -r "$f" ] || continue
    echo "PLF $f"
    echo "PLL $(plutil -extract Label raw -o - "$f" 2>/dev/null)"
    echo "PLP $(plutil -extract Program raw -o - "$f" 2>/dev/null)"
    echo "PLA $(plutil -extract ProgramArguments json -o - "$f" 2>/dev/null)"
    echo "PLR $(plutil -extract RunAtLoad raw -o - "$f" 2>/dev/null)"
    echo "PLK $(plutil -extract KeepAlive json -o - "$f" 2>/dev/null)"
  done
else
  if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    u=$(systemctl list-unit-files --state=enabled --no-legend --no-pager 2>/dev/null | awk '$1 ~ /\\.(service|timer|socket|path|mount)$/ && $1 !~ /@\\./ {print $1}')
    for x in $u; do echo "SD $x"; done
    [ -n "$u" ] && systemctl show -p Id -p ExecStart $u 2>/dev/null | sed 's/^/SS /'
  fi
  [ -x /etc/rc.local ] && echo "RC /etc/rc.local"
  for f in /etc/xdg/autostart/*.desktop "$HOME"/.config/autostart/*.desktop; do
    [ -r "$f" ] || continue
    echo "XF $f"
    echo "XN $(sed -n 's/^Name=//p' "$f" | head -n 1)"
    echo "XE $(sed -n 's/^Exec=//p' "$f" | head -n 1)"
    grep -qi '^Hidden=true' "$f" && echo "XH 1"
  done
fi
crontab -l 2>/dev/null | grep '^[[:space:]]*@reboot' | sed 's/^/CRON user:/'
grep -H '^[[:space:]]*@reboot' /etc/crontab /etc/cron.d/* 2>/dev/null | sed 's/^/CRON /'`;

function parseStartUnix(out) {
  // systemctl show: one block per unit, blank line between, properties in systemd's own order (not the -p order):
  // "Id=ssh.service", "ExecStart={ path=/usr/sbin/sshd ; argv[]=/usr/sbin/sshd -D ; … }"
  const exec = new Map();
  let blk = {};
  for (const l of [...tagged(out, 'SS'), '']) {
    if (!l.trim()) { if (blk.id) exec.set(blk.id, blk.cmd || ''); blk = {}; }
    else if (l.startsWith('Id=')) blk.id = l.slice(3).trim();
    else if (l.startsWith('ExecStart=')) blk.cmd = (l.match(/argv\[\]=([^;]*)/) || [])[1]?.trim();
  }
  const rows = [];
  let cur = null;
  const flush = () => { if (cur) rows.push(cur); cur = null; };
  for (const l of lines(out)) {
    const sp = l.indexOf(' '), tag = sp < 0 ? l : l.slice(0, sp), v = sp < 0 ? '' : l.slice(sp + 1).trim();
    if (tag === 'SS') continue;
    if (tag === 'PLF') { // macOS launchd plist; KeepAlive may be a dict (= kept alive on some condition)
      flush();
      const daemon = v.includes('/LaunchDaemons/');
      cur = { name: v.split('/').pop().replace(/\.plist$/, ''), type: daemon ? 'Launch daemon' : 'Launch agent', when: 'on demand', cmd: '', loc: v, user: v.startsWith('/Library/') ? '' : 'this user', _boot: daemon };
    } else if (cur && tag === 'PLL' && v) cur.name = v;
    else if (cur && tag === 'PLP' && v) cur.cmd = v;
    else if (cur && tag === 'PLA' && v && !cur.cmd) { try { cur.cmd = JSON.parse(v).join(' '); } catch { /* not an array */ } }
    else if (cur && ((tag === 'PLR' && v === 'true') || (tag === 'PLK' && v && v !== 'false'))) cur.when = cur._boot ? 'at boot' : 'at login';
    else if (tag === 'XF') { flush(); cur = { name: v.split('/').pop().replace(/\.desktop$/, ''), type: 'Desktop autostart', when: 'at login', cmd: '', loc: v, user: v.startsWith('/etc/') ? '' : 'this user' }; }
    else if (cur && tag === 'XN' && v) cur.name = v;
    else if (cur && tag === 'XE') cur.cmd = v;
    else if (cur && tag === 'XH') cur.when = 'hidden (off)';
    else if (tag === 'SD') { flush(); const kind = v.split('.').pop(); rows.push({ name: v.replace(/\.service$/, ''), type: `systemd ${kind}`, when: kind === 'timer' ? 'on schedule' : 'at boot', cmd: exec.get(v) || '', loc: '', user: '' }); }
    else if (tag === 'RC') { flush(); rows.push({ name: 'rc.local', type: 'rc.local script', when: 'at boot', cmd: v, loc: v, user: 'root' }); }
    else if (tag === 'CRON') { // "file:@reboot [user] command"; only system crontabs have the user field
      flush();
      const i = v.indexOf(':'), file = v.slice(0, i), rest = v.slice(i + 1).trim().replace(/^@reboot\s+/, '');
      const sys = file !== 'user', [user, ...cmd] = sys ? rest.split(/\s+/) : ['this user', rest];
      rows.push({ name: (sys ? cmd.join(' ') : rest).split(/\s+/)[0].split('/').pop(), type: 'cron @reboot', when: 'at boot', cmd: sys ? cmd.join(' ') : rest, loc: file === 'user' ? 'user crontab' : file, user });
    }
  }
  flush();
  for (const r of rows) delete r._boot;
  return { summary: startSummary(rows), cols: START_COLS, rows };
}

// Run keys and Startup folders (Win32_StartupCommand), plus enabled scheduled tasks with a boot or logon trigger.
// ponytail: tasks under \\Microsoft\\ are skipped (dozens of OS ones); show them if someone needs to audit Windows itself.
const START_WIN = `$rows = @(Get-CimInstance Win32_StartupCommand | ForEach-Object {
  [pscustomobject]@{ name = $_.Name; type = $(if ($_.Location -like 'HK*') { 'Run key' } else { 'Startup folder' }); when = 'at login'; cmd = $_.Command; loc = $_.Location; user = $_.User } })
$rows += @(Get-ScheduledTask | Where-Object { $_.State -ne 'Disabled' -and $_.TaskPath -notlike '\\Microsoft\\*' } | ForEach-Object {
  $t = $_; $k = @($t.Triggers | ForEach-Object { $_.CimClass.CimClassName })
  $w = @(); if ($k -contains 'MSFT_TaskBootTrigger') { $w += 'at boot' }; if ($k -contains 'MSFT_TaskLogonTrigger') { $w += 'at login' }
  if ($w.Count) { [pscustomobject]@{ name = $t.TaskName; type = 'Scheduled task'; when = $w -join ', '; loc = $t.TaskPath; user = $t.Principal.UserId
    cmd = (@($t.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)".Trim() }) -join '; ') } } })
ConvertTo-Json -InputObject $rows -Compress`;
function parseStartWin(out) {
  const rows = arr(psJson(out)).map(r => ({ name: r.name || '', type: r.type || '', when: r.when || '', cmd: r.cmd || '', loc: r.loc || '', user: r.user === 'Public' ? 'all users' : r.user || '' })); // HKLM Run keys / Common Startup report "Public"
  return { summary: startSummary(rows), cols: START_COLS, rows };
}

// ---------- Packages (everything the package managers know) and Apps (what was installed on top of the OS) ----------
// Total + one counter per value of `key` (most first). prefix: the counter also covers values that start with it
// (Windows packages count "installer (this user)" and "installer, system" under "installer").
const bySource = (rows, what, key = 'source', prefix = false) => {
  const n = {};
  for (const r of rows) n[r[key]] = (n[r[key]] || 0) + 1;
  return [{ label: what, v: rows.length, t: 'num', all: true },
    ...Object.entries(n).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, v, t: 'num', q: [[key, `^${esc(k)}${prefix ? '' : '$'}`]] }))];
};
const BREW = 'b=$(command -v brew || ls /opt/homebrew/bin/brew /usr/local/bin/brew 2>/dev/null | head -n 1)'; // ssh sessions often lack brew's PATH
// "name-1.2.3-r0" (apk) → [name, version]
const apkSplit = s => { const m = s.match(/^(.+)-([^-]+-r\d+)$/); return m ? [m[1], m[2]] : [s, '']; };
const DEB_BASE = /^(ubuntu-|linux-(generic|image|headers|modules|virtual|aws|azure|gcp|kvm)|grub|shim|efibootmgr|os-prober)/;
const snapRow = l => { const [name, version, , , vendor, notes = ''] = l.trim().split(/\s+/); return { name, version, vendor, notes }; };
const isBaseSnap = s => /base|core|snapd/.test(s.notes) || /^(core\d*|snapd|bare)$/.test(s.name);

const PKG_UNIX = `if [ "$(uname -s)" = Darwin ]; then
  ${BREW}
  if [ -n "$b" ]; then "$b" list --formula --versions 2>/dev/null | sed 's/^/BF /'; "$b" list --cask --versions 2>/dev/null | sed 's/^/BC /'; fi
  pkgutil --pkgs 2>/dev/null | sed 's/^/PK /'
else
  if command -v dpkg-query >/dev/null 2>&1; then
    dpkg-query -W -f='DP \${db:Status-Abbrev}\\t\${Package}\\t\${Version}\\t\${Architecture}\\t\${Installed-Size}\\t\${binary:Summary}\\n' 2>/dev/null
  elif command -v rpm >/dev/null 2>&1; then
    rpm -qa --qf 'RP %{NAME}\\t%{VERSION}-%{RELEASE}\\t%{ARCH}\\t%{SIZE}\\t%{SUMMARY}\\n' 2>/dev/null
  elif command -v apk >/dev/null 2>&1; then apk info -v 2>/dev/null | sed 's/^/AP /'
  elif command -v pacman >/dev/null 2>&1; then pacman -Q 2>/dev/null | sed 's/^/PM /'
  fi
  command -v snap >/dev/null 2>&1 && snap list 2>/dev/null | tail -n +2 | sed 's/^/SN /'
  command -v flatpak >/dev/null 2>&1 && flatpak list --columns=application,version,arch 2>/dev/null | sed 's/^/FP /'
fi
true # a missing optional tool above must not fail the whole section`;
const PKG_COLS = [
  { k: 'name', label: 'Name' }, { k: 'version', label: 'Version' }, { k: 'arch', label: 'Arch' },
  { k: 'size', label: 'Size', t: 'bytes' }, { k: 'source', label: 'Source' }, { k: 'desc', label: 'Description' },
];
function parsePkgUnix(out) {
  const rows = [];
  const add = (name, version, source, x = {}) => rows.push({ name, version: version || '', arch: x.arch || '', size: x.size ?? null, source, desc: x.desc || '' });
  for (const l of lines(out)) {
    const sp = l.indexOf(' '), tag = l.slice(0, sp), v = l.slice(sp + 1);
    if (tag === 'DP') { // "ii \tname\tversion\tarch\tsizeKB\tsummary"; only installed (ii) or held (hi)
      const [st, name, version, arch, kb, desc] = v.split('\t');
      if (/^[ih]i/.test(st) && name) add(name, version, 'dpkg', { arch, size: num(kb) == null ? null : num(kb) * 1024, desc });
    } else if (tag === 'RP') {
      const [name, version, arch, size, desc] = v.split('\t');
      if (name && name !== 'gpg-pubkey') add(name, version, 'rpm', { arch: arch === '(none)' ? '' : arch, size: num(size), desc });
    } else if (tag === 'AP') add(...apkSplit(v.trim()), 'apk');
    else if (tag === 'PM') { const [name, version] = v.trim().split(/\s+/); add(name, version, 'pacman'); }
    else if (tag === 'SN') { const s = snapRow(v); if (s.name) add(s.name, s.version, 'snap', { desc: s.vendor }); }
    else if (tag === 'FP') { const [name, version, arch] = v.split('\t'); if (name) add(name.trim(), version, 'flatpak', { arch }); }
    else if (tag === 'BF' || tag === 'BC') { const [name, ...vers] = v.trim().split(/\s+/); if (name) add(name, vers.join(', '), tag === 'BF' ? 'brew' : 'brew cask'); }
    else if (tag === 'PK' && v.trim()) add(v.trim(), '', 'pkgutil'); // ponytail: receipt ids only; versions would cost one pkgutil call each
  }
  return { summary: bySource(rows, 'Packages'), cols: PKG_COLS, rows };
}

// Linux apps: packages someone asked for after the OS was installed, plus snap / flatpak apps and /opt, /usr/local/bin.
// Debian/Ubuntu: manually-marked packages minus the installer's own list (when the image kept one), Debian's base
// priorities (required / important / standard) and kernel / boot / ubuntu-* meta packages.
// RHEL family: user-installed packages minus the installer's transaction (@anaconda) and minus anything installed
// within an hour of the oldest package (the OS image, when it was built without dnf history).
// ponytail: heuristics; on RHEL-family images a base package upgraded later counts as new (its install time moves).
const APPS_UNIX = `if [ "$(uname -s)" = Darwin ]; then
  for a in /Applications/*.app /Applications/*/*.app "$HOME"/Applications/*.app; do
    [ -d "$a" ] || continue
    echo "MA $a"
    echo "MI $(plutil -extract CFBundleIdentifier raw -o - "$a/Contents/Info.plist" 2>/dev/null)"
    echo "MV $(plutil -extract CFBundleShortVersionString raw -o - "$a/Contents/Info.plist" 2>/dev/null)"
    [ -d "$a/Contents/_MASReceipt" ] && echo "MS 1"
  done
  ${BREW}
  if [ -n "$b" ]; then "$b" leaves 2>/dev/null | sed 's/^/BL /'; "$b" list --cask --versions 2>/dev/null | sed 's/^/BC /'; fi
else
  if command -v apt-mark >/dev/null 2>&1; then
    m=$(apt-mark showmanual 2>/dev/null)
    [ -n "$m" ] && dpkg-query -W -f='DM \${Package}\\t\${Version}\\t\${binary:Summary}\\t\${Priority}\\n' $m 2>/dev/null
    [ -r /var/log/installer/initial-status.gz ] && zcat /var/log/installer/initial-status.gz | sed -n 's/^Package: /IB /p'
  elif command -v dnf >/dev/null 2>&1; then
    u=$(dnf -q -C repoquery --userinstalled --qf '%{name}\\n' 2>/dev/null)
    [ -n "$u" ] && rpm -q --qf 'DN %{NAME}\\t%{VERSION}-%{RELEASE}\\t%{SUMMARY}\\t%{INSTALLTIME}\\n' $u 2>/dev/null
    rpm -qa --qf '%{INSTALLTIME}\\n' 2>/dev/null | sort -n | head -n 1 | sed 's/^/T0 /'
    dnf -q -C history info 1 2>/dev/null | grep '@anaconda' | sed 's/^/HB /'
  elif command -v pacman >/dev/null 2>&1; then pacman -Qe 2>/dev/null | sed 's/^/PE /'
  elif [ -r /etc/apk/world ]; then sed 's/^/AW /' /etc/apk/world
  fi
  command -v snap >/dev/null 2>&1 && snap list 2>/dev/null | tail -n +2 | sed 's/^/SN /'
  command -v flatpak >/dev/null 2>&1 && flatpak list --app --columns=application,version 2>/dev/null | sed 's/^/FA /'
  for d in /opt/*/; do [ -d "$d" ] && echo "OP $d"; done
  ls -1 /usr/local/bin 2>/dev/null | sed 's/^/UL /'
fi
true`;
const APP_COLS = [
  { k: 'name', label: 'Name' }, { k: 'version', label: 'Version' }, { k: 'source', label: 'Source' },
  { k: 'vendor', label: 'ID / Publisher' }, { k: 'date', label: 'Installed' }, { k: 'loc', label: 'Location' },
];
function parseAppsUnix(out) {
  const rows = [], base = new Set();
  const add = (name, version, source, x = {}) => rows.push({ name, version: version || '', source, vendor: x.vendor || '', date: '', loc: x.loc || '' });
  let mac = null, t0 = null;
  for (const l of lines(out)) {
    const sp = l.indexOf(' '), tag = sp < 0 ? l : l.slice(0, sp), v = sp < 0 ? '' : l.slice(sp + 1);
    if (tag === 'IB') base.add(v.trim());
    else if (tag === 'HB') { // dnf history info 1: "    Install acl-2.3.1-4.el9.x86_64   @anaconda"
      const m = v.match(/^\s*Install(?:ed)?\s+(\S+)/);
      if (m) base.add(m[1].replace(/(\.[^.-]+)?$/, '').replace(/-[^-]+-[^-]+$/, ''));
    } else if (tag === 'DM') {
      const [name, version, desc, prio] = v.split('\t');
      if (name && !/^(required|important|standard)$/.test((prio || '').trim()) && !DEB_BASE.test(name)) add(name, version, 'apt (manual)', { vendor: desc });
    }
    else if (tag === 'T0') t0 = num(v.trim());
    else if (tag === 'DN') {
      const [name, version, desc, at] = v.split('\t');
      if (name) { add(name, version, 'dnf (user)', { vendor: desc }); rows[rows.length - 1].at = num(at); }
    }
    else if (tag === 'PE') { const [name, version] = v.trim().split(/\s+/); add(name, version, 'pacman (explicit)'); }
    else if (tag === 'AW' && v.trim()) add(v.trim().split(/[<>=~]/)[0], '', 'apk (world)');
    else if (tag === 'SN') { const s = snapRow(v); if (s.name && !isBaseSnap(s)) add(s.name, s.version, 'snap', { vendor: s.vendor }); }
    else if (tag === 'FA') { const [name, version] = v.split('\t'); if (name) add(name.trim(), version, 'flatpak'); }
    else if (tag === 'OP') add(v.replace(/\/+$/, '').split('/').pop(), '', '/opt', { loc: v.replace(/\/+$/, '') });
    else if (tag === 'UL' && v.trim()) add(v.trim(), '', '/usr/local/bin', { loc: `/usr/local/bin/${v.trim()}` });
    else if (tag === 'MA') { mac = { name: v.split('/').pop().replace(/\.app$/, ''), version: '', source: 'Applications', vendor: '', date: '', loc: v }; rows.push(mac); }
    else if (mac && tag === 'MI') mac.vendor = v.trim();
    else if (mac && tag === 'MV') mac.version = v.trim();
    else if (mac && tag === 'MS') mac.source = 'App Store';
    else if (tag === 'BL') add(v.trim(), '', 'brew');
    else if (tag === 'BC') { const [name, ...vers] = v.trim().split(/\s+/); if (name) add(name, vers.join(', '), 'brew cask'); }
  }
  const keep = rows.filter(r => !(/^(apt|dnf)/.test(r.source) && base.has(r.name)) && !/^com\.apple\./.test(r.vendor)
    && !(r.at != null && t0 != null && r.at <= t0 + 3600));
  for (const r of keep) { if (r.at) r.date = new Date(r.at * 1000).toISOString().slice(0, 10); delete r.at; }
  return { summary: bySource(keep, 'Apps'), cols: APP_COLS, rows: keep };
}

// Windows: the "Programs and Features" list (uninstall keys, 64-bit, 32-bit, per user). Packages = all of it plus
// installed updates (hotfixes); Apps = without system components and updates, plus Store apps for this user.
// (The WOW6432Node view says where the installer registered, not the program's bitness: 64-bit Chrome sits there.)
const WIN_UNINSTALL = `$keys = @{ 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' = 'installer'
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' = 'installer'
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' = 'installer (this user)' }
$rows = @(foreach ($k in $keys.Keys) { Get-ItemProperty $k -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | ForEach-Object {
  [pscustomobject]@{ name = $_.DisplayName; version = $_.DisplayVersion; vendor = $_.Publisher; date = $_.InstallDate; loc = $_.InstallLocation
    size = $(if ($_.EstimatedSize) { [int64]$_.EstimatedSize * 1KB }); source = $keys[$k]
    sys = ($_.SystemComponent -eq 1); upd = [bool]($_.ParentKeyName -or $_.ReleaseType -match 'Update|Hotfix') } } })`;
const PKG_WIN = `${WIN_UNINSTALL}
$rows += @(Get-HotFix -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ name = $_.HotFixID; version = ''; vendor = $_.Description; date = $(if ($_.InstalledOn) { $_.InstalledOn.ToString('yyyyMMdd') }); loc = ''; size = $null; source = 'update'; sys = $false; upd = $true } })
ConvertTo-Json -InputObject $rows -Compress`;
const APPS_WIN = `${WIN_UNINSTALL}
$rows = @($rows | Where-Object { -not $_.sys -and -not $_.upd })
try { $rows += @(Get-AppxPackage -ErrorAction Stop | Where-Object { $_.SignatureKind -eq 'Store' -and -not $_.IsFramework } | ForEach-Object {
  [pscustomobject]@{ name = $_.Name; version = "$($_.Version)"; vendor = $_.Publisher -replace '^CN=([^,]+).*', '$1'; date = ''; loc = $_.InstallLocation; size = $null; source = 'Microsoft Store' } }) } catch {}
ConvertTo-Json -InputObject $rows -Compress`;
const ymd = s => (/^\d{8}$/.test(s || '') ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : s || '');
// The same program can sit under two keys (or twice under one): keep one row per name + version + source.
function winRows(out) {
  const seen = new Set();
  return arr(psJson(out)).map(r => ({ name: r.name || '', version: r.version || '', vendor: r.vendor || '', date: ymd(r.date), loc: r.loc || '', size: num(r.size), source: r.source || '', sys: !!r.sys }))
    .filter(r => { const k = `${r.name}|${r.version}|${r.source}`; return r.name && !seen.has(k) && seen.add(k); });
}
function parsePkgWin(out) {
  const rows = winRows(out).map(({ sys, ...r }) => ({ ...r, source: sys ? `${r.source}, system` : r.source }));
  return {
    summary: bySource(rows.map(r => ({ source: r.source.replace(/ \(.*|, system/g, '') })), 'Packages', 'source', true),
    cols: [{ k: 'name', label: 'Name' }, { k: 'version', label: 'Version' }, { k: 'vendor', label: 'Publisher' }, { k: 'date', label: 'Installed' },
      { k: 'size', label: 'Size', t: 'bytes' }, { k: 'source', label: 'Source' }],
    rows,
  };
}
// Visual C++ runtimes are pulled in by other programs, not chosen by anyone: Packages lists them, Apps doesn't.
function parseAppsWin(out) {
  const rows = winRows(out).map(({ sys, size, ...r }) => r).filter(r => !/^Microsoft Visual C\+\+ .*(Redistributable|Runtime)/i.test(r.name));
  return { summary: bySource(rows, 'Apps'), cols: APP_COLS, rows };
}

// ---------- Devices (USB, PCI, input, disks, network cards, displays, Bluetooth …) ----------
const DEV_COLS = [
  { k: 'name', label: 'Name' }, { k: 'type', label: 'Type' }, { k: 'vendor', label: 'Vendor' },
  { k: 'id', label: 'ID' }, { k: 'serial', label: 'Serial number' }, { k: 'detail', label: 'Details' }, { k: 'status', label: 'Status' },
];
// "Not Provided", all zeros and the like are no serial at all
const serialOf = x => { const t = String(x ?? '').trim(); return !t || /^(not provided|none|default string|to be filled.*|0+|n\/a|unknown)$/i.test(t) ? '' : t; };
const devResult = rows => ({ summary: bySource(rows, 'Devices', 'type'), cols: DEV_COLS, rows });
// Linux: sysfs for USB and network (always there; lsusb often isn't), lspci names when installed, input devices
// from /proc, physical disks from lsblk. macOS: system_profiler JSON (after a SPJSON line).
const DEV_UNIX = `if [ "$(uname -s)" = Darwin ]; then
  echo SPJSON
  system_profiler SPHardwareDataType SPUSBHostDataType SPUSBDataType SPThunderboltDataType SPBluetoothDataType SPCameraDataType SPDisplaysDataType SPNVMeDataType SPSPIDataType SPAudioDataType -json -detailLevel basic 2>/dev/null
else
  for d in /sys/bus/usb/devices/*; do
    [ -f "$d/idVendor" ] || continue
    printf 'USB %s:%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$(cat "$d/idVendor")" "$(cat "$d/idProduct")" "$(cat "$d/manufacturer" 2>/dev/null)" "$(cat "$d/product" 2>/dev/null)" "$(cat "$d/bDeviceClass" 2>/dev/null)" "$(cat "$d/speed" 2>/dev/null)" "$(cat "$d/serial" 2>/dev/null)"
  done
  if command -v lspci >/dev/null 2>&1; then lspci -mm 2>/dev/null | sed 's/^/PCI /'
  else for d in /sys/bus/pci/devices/*; do [ -f "$d/class" ] && printf 'PCX %s\\t%s\\t%s\\t%s\\n' "\${d##*/}" "$(cat "$d/vendor")" "$(cat "$d/device")" "$(cat "$d/class")"; done
  fi
  sed 's/^/IN /' /proc/bus/input/devices 2>/dev/null
  lsblk -dbP -o NAME,SIZE,TYPE,MODEL,TRAN,VENDOR,SERIAL 2>/dev/null | sed 's/^/BLK /'
  # the machine itself; product_serial is readable by root only, so it is often blank
  d=/sys/class/dmi/id; [ -r $d/product_name ] && printf 'SYS %s\\t%s\\t%s\\n' "$(cat $d/sys_vendor 2>/dev/null)" "$(cat $d/product_name 2>/dev/null)" "$(cat $d/product_serial 2>/dev/null)"
  for n in /sys/class/net/*; do
    [ -e "$n/device" ] || continue
    printf 'NET %s\\t%s\\t%s\\t%s\\n' "\${n##*/}" "$(cat "$n/address" 2>/dev/null)" "$(cat "$n/operstate" 2>/dev/null)" "$(basename "$(readlink -f "$n/device/driver")" 2>/dev/null)"
  done
fi
true`;
const PCI_CLASS = { '01': 'Storage controller', '02': 'Network controller', '03': 'Display controller', '04': 'Multimedia', '06': 'Bridge', '0c': 'Serial bus (USB…)' };
const USB_SPEED = { 1.5: '1.5 Mb/s', 12: '12 Mb/s', 480: '480 Mb/s', 5000: '5 Gb/s', 10000: '10 Gb/s', 20000: '20 Gb/s' };

function parseDevLinux(out) {
  const rows = [];
  const add = (name, type, x = {}) => rows.push({ name: name || '', type, vendor: x.vendor || '', id: x.id || '', serial: serialOf(x.serial), detail: x.detail || '', status: x.status || '' });
  let inp = null;
  const flushIn = () => {
    if (inp?.name) {
      const h = inp.handlers || '';
      add(inp.name, /\bkbd\b/.test(h) && /\bleds\b|sysrq/.test(h) ? 'Keyboard' : /\bmouse\d*\b/.test(h) ? 'Mouse / pointer' : 'Input', { id: inp.id, detail: h });
    }
    inp = null;
  };
  for (const l of lines(out)) {
    const sp = l.indexOf(' '), tag = sp < 0 ? l : l.slice(0, sp), v = sp < 0 ? '' : l.slice(sp + 1);
    if (tag === 'IN') { // /proc/bus/input/devices: blocks of I:/N:/H: lines, blank line between
      if (!v.trim()) { flushIn(); continue; }
      inp = inp || {};
      const m = v.match(/^([A-Z]): (.*)$/);
      if (!m) continue;
      if (m[1] === 'N') inp.name = (m[2].match(/Name="(.*)"/) || [])[1];
      else if (m[1] === 'H') inp.handlers = m[2].replace(/^Handlers=/, '').trim();
      else if (m[1] === 'I') { const vp = m[2].match(/Vendor=(\w+) Product=(\w+)/); if (vp) inp.id = `${vp[1]}:${vp[2]}`; }
      continue;
    }
    flushIn();
    if (tag === 'USB') {
      const [id, vendor, product, cls, speed, serial] = v.split('\t');
      add(product || 'USB device', cls === '09' ? 'USB hub' : 'USB', { vendor, id, serial, detail: USB_SPEED[speed] || (speed ? `${speed} Mb/s` : '') });
    } else if (tag === 'PCI') { // lspci -mm: 00:02.0 "VGA compatible controller" "Intel Corporation" "HD Graphics 620" -r02 "Lenovo" "ThinkPad"
      const slot = v.split(' ')[0], q = [...v.matchAll(/"([^"]*)"/g)].map(m => m[1]);
      add(q[2], 'PCI', { vendor: q[1], id: slot, detail: q[0] });
    } else if (tag === 'PCX') { // no lspci: numeric ids only
      const [slot, vendor, device, cls] = v.split('\t');
      add(`${vendor.replace(/^0x/, '')}:${device.replace(/^0x/, '')}`, 'PCI', { id: slot, detail: PCI_CLASS[cls.replace(/^0x/, '').slice(0, 2)] || `class ${cls}` });
    } else if (tag === 'BLK') { // NAME="sda" SIZE="1234" TYPE="disk" MODEL="…" TRAN="sata" VENDOR="…"
      const f = Object.fromEntries([...v.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], m[2].trim()]));
      if (f.TYPE === 'disk' || f.TYPE === 'rom') {
        add(f.MODEL || f.NAME, f.TYPE === 'rom' ? 'CD/DVD' : 'Disk', { vendor: f.VENDOR, id: `/dev/${f.NAME}`, serial: f.SERIAL, detail: [num(f.SIZE) ? `${(num(f.SIZE) / 1e9).toFixed(1)} GB` : '', f.TRAN].filter(Boolean).join(' · ') });
      }
    } else if (tag === 'SYS') {
      const [vendor, model, serial] = v.split('\t');
      add(model, 'Computer', { vendor, serial });
    } else if (tag === 'NET') {
      const [name, mac, state, driver] = v.split('\t');
      add(name, 'Network card', { id: mac, detail: driver ? `driver ${driver}` : '', status: state });
    }
  }
  flushIn();
  return devResult(rows);
}

// system_profiler -json: { SPUSBHostDataType: [...], … }; each type nests devices under _items.
function parseDevMac(json) {
  const rows = [];
  const add = (name, type, x = {}) => rows.push({ name: name || '', type, vendor: x.vendor || '', id: x.id || '', serial: serialOf(x.serial), detail: x.detail || '', status: x.status || '' });
  for (const h of json.SPHardwareDataType || []) add(h.machine_name || h._name, 'Computer', { vendor: 'Apple', id: h.machine_model, serial: h.serial_number, detail: h.chip_type || h.cpu_type || '' });
  const walk = (items, f, depth = 0) => { for (const it of items || []) { f(it, depth); walk(it._items, f, depth + 1); } };
  const usb = (it, depth) => { // depth 0 = the bus / controller itself
    if (!depth) return;
    const vid = it.USBDeviceKeyVendorID || it.vendor_id || '', pid = it.USBDeviceKeyProductID || it.product_id || '';
    add(it._name, /\bhub\b/i.test(it._name || '') ? 'USB hub' : 'USB', { vendor: it.USBDeviceKeyVendorName || it.manufacturer || '', id: vid && pid ? `${vid}:${pid}` : vid, serial: it.USBDeviceKeySerialNumber || it.serial_num, detail: it.USBDeviceKeyLinkSpeed || it.device_speed || '' });
  };
  walk(json.SPUSBHostDataType, usb);
  walk(json.SPUSBDataType, usb);
  walk(json.SPThunderboltDataType, (it, depth) => { if (depth) add(it._name || it.device_name_key, 'Thunderbolt', { vendor: it.vendor_name_key }); });
  for (const bt of json.SPBluetoothDataType || []) {
    for (const [list, status] of [[bt.device_connected, 'connected'], [bt.device_not_connected, 'paired']]) {
      for (const d of list || []) {
        for (const [name, p] of Object.entries(d)) add(name, 'Bluetooth', { id: p.device_address, detail: (p.device_minorType || '').replace(/^\w/, c => c.toUpperCase()), status });
      }
    }
  }
  walk(json.SPCameraDataType, it => add(it._name, 'Camera', { id: it['spcamera_model-id'] }));
  for (const g of json.SPDisplaysDataType || []) {
    add(g._name, 'GPU', { vendor: (g.spdisplays_vendor || '').replace(/^sppci_vendor_/, ''), detail: g.sppci_cores ? `${g.sppci_cores} cores` : '' });
    for (const d of g.spdisplays_ndrvs || []) add(d._name, 'Display', { serial: d['_spdisplays_display-serial-number'], detail: d._spdisplays_resolution || d._spdisplays_pixels || '', status: d.spdisplays_main === 'spdisplays_yes' ? 'main' : '' });
  }
  walk(json.SPNVMeDataType, (it, depth) => { if (depth) add(it._name, 'Disk', { id: it.bsd_name ? `/dev/${it.bsd_name}` : '', serial: it.device_serial, detail: [it.size, 'NVMe'].filter(Boolean).join(' · '), status: it.smart_status }); });
  walk(json.SPSPIDataType, it => add(it._name, /keyboard/i.test(it._name) ? 'Keyboard' : 'Input', { vendor: it.f_manufacturer, id: it.a_product_id, serial: it.d_serial_num }));
  walk(json.SPAudioDataType, (it, depth) => { if (depth) add(it._name, 'Audio', { vendor: it.coreaudio_device_manufacturer, detail: (it.coreaudio_device_transport || '').replace(/^coreaudio_device_type_/, '') }); });
  return devResult(rows);
}
function parseDevUnix(out) {
  const i = String(out || '').indexOf('SPJSON');
  if (i < 0) return parseDevLinux(out);
  let json = {};
  try { json = JSON.parse(out.slice(i + 6)); } catch { /* system_profiler printed nothing usable */ }
  return parseDevMac(json);
}

// Windows PnP classes → the type names Linux / macOS rows use. Plumbing classes (ACPI and bus "System" devices,
// software devices, volumes …) are left out: a VM has ~130 of them and they bury the keyboard, mouse and disks.
// ponytail: fixed lists; add a class to WIN_DEV_TYPE when a server shows one with a raw name.
const WIN_DEV_HIDE = /^(System|SoftwareDevice|SoftwareComponent|Volume|VolumeSnapshot|LegacyDriver|Computer|Processor|PrintQueue)$/;
const WIN_DEV_TYPE = {
  Net: 'Network card', DiskDrive: 'Disk', CDROM: 'CD/DVD', HDC: 'Storage controller', SCSIAdapter: 'Storage controller',
  HIDClass: 'Input', Mouse: 'Mouse / pointer', Keyboard: 'Keyboard', USB: 'USB', Display: 'GPU', Monitor: 'Display',
  Image: 'Camera', Camera: 'Camera', MEDIA: 'Audio', AudioEndpoint: 'Audio', Bluetooth: 'Bluetooth', WPD: 'Portable device',
  Printer: 'Printer', Battery: 'Battery', SmartCardReader: 'Smart card reader', Biometric: 'Biometric', ThisComputer: 'Computer',
};
// USB\VID_046D&PID_C534\5&2A1B… is a made-up instance id ("&" inside); USB\VID_0781&PID_5581\4C530001… is a serial.
const usbSerial = id => { const m = String(id).match(/^USB\\VID_\w+&PID_\w+\\([^\\&]+)$/i); return m ? m[1] : ''; };
// Serials: disks from Win32_DiskDrive (matched on the PnP id), USB from the instance id when it is a real serial,
// and the machine's own from the BIOS.
const DEV_WIN = `$ser = @{}; Get-CimInstance Win32_DiskDrive | ForEach-Object { $ser[$_.PNPDeviceID] = "$($_.SerialNumber)".Trim() }
$rows = @(Get-CimInstance Win32_PnPEntity | Where-Object { $_.PNPClass -and $_.Present -ne $false } | ForEach-Object {
  [pscustomobject]@{ name = $_.Name; type = $_.PNPClass; vendor = $_.Manufacturer; id = $_.DeviceID; status = $_.Status; serial = $ser[$_.DeviceID] } })
$cs = Get-CimInstance Win32_ComputerSystem
$rows += [pscustomobject]@{ name = $cs.Model; type = 'ThisComputer'; vendor = $cs.Manufacturer; id = ''; status = ''; serial = (Get-CimInstance Win32_BIOS).SerialNumber }
ConvertTo-Json -InputObject $rows -Compress`;
function parseDevWin(out) {
  return devResult(arr(psJson(out)).filter(d => !WIN_DEV_HIDE.test(d.type || ''))
    .map(d => ({ name: (d.name || '').trim(), type: WIN_DEV_TYPE[d.type] || d.type || '', vendor: d.vendor || '', id: d.id || '',
      serial: serialOf(d.serial || usbSerial(d.id)), detail: d.type === 'ThisComputer' ? '' : d.type || '', status: d.status || '' })));
}

// ---------- actions ----------
const SVC_ACTIONS = ['start', 'stop', 'restart'];
// Start / stop / restart one service. os: 'linux' | 'macos' | 'windows'; domain (macOS): 'system' | 'user'.
// Names come from the server's own list but are still checked: nothing outside [\w@.:+-] (and spaces on Windows).
function svcCmd(os, name, action, domain) {
  if (!SVC_ACTIONS.includes(action)) throw new Error(`Unknown service action: ${action}`);
  const n = String(name || '');
  if (!(os === 'windows' ? /^[\w@.:+\- ]{1,256}$/ : /^[\w@.:+-]{1,256}$/).test(n)) throw new Error(`Invalid service name: ${n}`);
  if (os === 'windows') {
    const verb = { start: 'Start-Service', stop: 'Stop-Service', restart: 'Restart-Service' }[action];
    return psCommand(`${verb} -Name ${psQuote(n)}${action === 'start' ? '' : ' -Force'} -ErrorAction Stop`);
  }
  if (os === 'macos') { // launchd: kickstart starts it (-k: kill first = restart); SIGTERM stops it (KeepAlive jobs come back)
    const target = domain === 'user' ? `gui/$(id -u)/${n}` : `system/${n}`;
    return action === 'stop' ? `launchctl kill SIGTERM ${target}` : `launchctl kickstart${action === 'restart' ? ' -k' : ''} ${target}`;
  }
  const unit = /\.[a-z]+$/.test(n) ? n : `${n}.service`;
  return `if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then systemctl ${action} ${unit}; else service ${n} ${action}; fi`;
}
// Kill one process on Windows (Unix uses maint.js killCmd). Same PID rule: plain integer, never 0 / 4 (System).
function winKillCmd(pid, force) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 4) throw new Error(`Refusing to kill PID ${pid}`);
  return psCommand(`Stop-Process -Id ${n}${force ? ' -Force' : ''} -ErrorAction Stop`);
}

const SECTIONS = {
  capacity: { unix: CAP_UNIX, win: CAP_WIN, parseUnix: parseCapUnix, parseWin: parseCapWin },
  devices: { unix: DEV_UNIX, win: DEV_WIN, parseUnix: parseDevUnix, parseWin: parseDevWin },
  packages: { unix: PKG_UNIX, win: PKG_WIN, parseUnix: parsePkgUnix, parseWin: parsePkgWin },
  apps: { unix: APPS_UNIX, win: APPS_WIN, parseUnix: parseAppsUnix, parseWin: parseAppsWin },
  processes: { unix: PROC_UNIX, win: PROC_WIN, parseUnix: parseProcUnix, parseWin: parseProcWin },
  services: { unix: SVC_UNIX, win: SVC_WIN, parseUnix: parseSvcUnix, parseWin: parseSvcWin },
  startup: { unix: START_UNIX, win: START_WIN, parseUnix: parseStartUnix, parseWin: parseStartWin },
};
function section(name) {
  const s = SECTIONS[name];
  if (!s) throw new Error(`Unknown inventory section: ${name}`);
  return s;
}
// Windows PowerShell writes in the console code page: force UTF-8 so volume labels and command lines keep their characters.
const invCmd = (name, win) => (win ? psCommand('[Console]::OutputEncoding = [Text.Encoding]::UTF8\n' + section(name).win) : section(name).unix);
const parseInv = (name, win, out) => (win ? section(name).parseWin : section(name).parseUnix)(out);

module.exports = { invCmd, parseInv, svcCmd, winKillCmd, SECTIONS: Object.keys(SECTIONS), etimeSec, CAP_UNIX, PROC_UNIX, SVC_UNIX, START_UNIX, PKG_UNIX, APPS_UNIX, DEV_UNIX };
