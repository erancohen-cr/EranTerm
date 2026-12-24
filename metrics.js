// One SSH exec gathers everything; no agent on the server. Linux and macOS.
// macOS: CPU from top (idle %), memory = active + wired + compressed pages, disk from the Data volume
// (on APFS "/" is the small sealed system volume, so used = total - available).
const METRICS_CMD = `if [ "$(uname -s)" = Darwin ]; then
  top -l 2 -n 0 -s 1 | awk '/CPU usage/{i=$7} END{sub("%","",i); print "CPUIDLE", i}'
  /usr/bin/vm_stat | awk -v t="$(/usr/sbin/sysctl -n hw.memsize)" '/page size of/{ps=$8} /Pages active/{a=$3} /Pages wired down/{w=$4} /occupied by compressor/{c=$5} END{print "MEM", t, (a+w+c)*ps}'
  d=/System/Volumes/Data; [ -d "$d" ] || d=/
  df -k "$d" | awk 'NR==2{print "DISK", $2*1024, ($2-$4)*1024}'
else
  head -1 /proc/stat; sleep 0.5; head -1 /proc/stat
  free -b | awk '/^Mem:/{print "MEM",$2,$3}'
  df -B1 / | awk 'NR==2{print "DISK",$2,$3}'
fi`;

function parseMetrics(stdout) {
  const lines = stdout.trim().split('\n');
  const pick = tag => {
    const l = lines.find(x => x.startsWith(tag + ' '));
    return l ? l.trim().split(/\s+/).slice(1).map(Number) : [null, null];
  };
  let cpu = null;
  const cpus = lines.filter(l => l.startsWith('cpu ')).map(l => l.trim().split(/\s+/).slice(1).map(Number));
  if (cpus.length === 2) {
    const total = a => a.reduce((s, n) => s + n, 0);
    const idle = a => a[3] + (a[4] || 0); // idle + iowait
    const dt = total(cpus[1]) - total(cpus[0]);
    cpu = dt > 0 ? Math.round((1 - (idle(cpus[1]) - idle(cpus[0])) / dt) * 100) : 0;
  }
  const [idlePct] = pick('CPUIDLE');
  if (cpu == null && Number.isFinite(idlePct)) cpu = Math.round(100 - idlePct);
  const [memTotal, memUsed] = pick('MEM');
  const [diskTotal, diskUsed] = pick('DISK');
  return { cpu, memUsed, memTotal, diskUsed, diskTotal };
}

// Top processes + uptime/load/cores. Same ps flags work on Linux (procps) and macOS (BSD ps).
// sortBy: 'cpu' | 'mem'. ponytail: fixed 15 rows; make it a parameter if someone needs more.
const TOP_CMD = sortBy => `echo "UPTIME $(uptime)"; echo "CORES $(getconf _NPROCESSORS_ONLN 2>/dev/null)"
if [ "$(uname -s)" = Darwin ]; then
  sysctl -n vm.swapusage 2>/dev/null | awk 'function b(x){u=substr(x,length(x));v=x+0;return u=="G"?v*1073741824:u=="M"?v*1048576:u=="K"?v*1024:v} {print "SWAP", b($3), b($6)}'
else
  free -b 2>/dev/null | awk '/^Mem:/{print "MEMAVAIL", $7} /^Swap:/{print "SWAP", $2, $3}'
fi
if [ -r /proc/self/stat ]; then
  # ps pcpu on Linux is the lifetime average (and wrong in containers with a virtual /proc/uptime), so measure the
  # last second instead: utime+stime ticks (fields 14, 15 of /proc/PID/stat; the name in () may hold spaces).
  snap() { cat /proc/[0-9]*/stat 2>/dev/null | awk '{p=$1; sub(/^.*\\) /, ""); print p, $12 + $13}'; }
  A=$(snap); T0=$(cut -d' ' -f1 /proc/uptime); sleep 1; B=$(snap); T1=$(cut -d' ' -f1 /proc/uptime)
  { echo "$A" | sed 's/^/A /'; echo "$B" | sed 's/^/B /'; ps -eo pid,user,pmem,rss,comm | tail -n +2 | sed 's/^ */P /'; } |
    awk -v hz="$(getconf CLK_TCK 2>/dev/null || echo 100)" -v dt="$(echo "$T0 $T1" | awk '{d=$2-$1; print (d > 0 ? d : 1)}')" '
      $1=="A"{a[$2]=$3; next} $1=="B"{b[$2]=$3; next}
      {c = ($2 in a && $2 in b) ? (b[$2]-a[$2])*100/hz/dt : 0; if (c < 0) c = 0; cmd=$6; for (i=7; i<=NF; i++) cmd=cmd" "$i
       printf "PROC %s %s %.1f %s %s %s\\n", $2, $3, c, $4, $5, cmd}' | sort -k${sortBy === 'mem' ? 5 : 4} -nr | head -n 15
else
  ps -eo pid,user,pcpu,pmem,rss,comm | tail -n +2 | sort -k${sortBy === 'mem' ? 4 : 3} -nr | head -n 15 | sed 's/^ */PROC /'
fi`;

function parseTop(stdout) {
  const lines = stdout.split('\n');
  const up = (lines.find(l => l.startsWith('UPTIME ')) || '').slice(7);
  const load = (up.match(/load averages?:\s*([\d.,]+)[,\s]+([\d.,]+)[,\s]+([\d.,]+)/) || []).slice(1, 4)
    .map(x => Number(x.replace(/,$/, '').replace(',', '.')));
  const uptime = (up.match(/up\s+(.*?),\s+\d+\s+users?/) || up.match(/up\s+(.*?),\s+load/) || [])[1] || '';
  const cores = Number((lines.find(l => l.startsWith('CORES ')) || '').slice(6)) || null;
  const procs = lines.filter(l => l.startsWith('PROC ')).map(l => {
    const [pid, user, cpu, mem, rss, ...cmd] = l.slice(5).trim().split(/\s+/);
    // ps / the sampler count 100% per core; divide by the cores so it reads as % of the whole server, like the gauge.
    const cpuCores = Number(cpu) / 100;
    return { pid: Number(pid), user, cpu: cores ? Math.min(100, Number(cpu) / cores) : Number(cpu), cpuCores, mem: Number(mem), rss: Number(rss) * 1024, command: cmd.join(' ') };
  }).filter(p => Number.isFinite(p.pid));
  const nums = tag => ((lines.find(l => l.startsWith(tag + ' ')) || '').split(/\s+/).slice(1).map(Number));
  const [swapTotal = null, swapUsed = null] = nums('SWAP');
  const [memAvail = null] = nums('MEMAVAIL');
  return { uptime: uptime.trim(), load: load.length === 3 ? load : null, cores, procs, swapTotal, swapUsed, memAvail };
}

// Network and disk I/O (Metrics tab): two snapshots of the counters one second apart, rates = difference / time.
// Every line: TS <seconds> starts a snapshot; NET <iface> <rx bytes> <tx bytes> <rx packets> <tx packets> <errors> <drops>.
// Linux also: TCP <segments sent> <segments retransmitted> (/proc/net/snmp) per snapshot, and once SPEED <iface> <link Mb/s> (-1 = unknown).
// Linux: DSK <disk> <reads> <sectors read> <ms reading> <writes> <sectors written> <ms writing> <ms busy> (/proc/diskstats,
// whole disks only: the names in /sys/block). macOS has no such counters: iostat prints the 1 s interval itself,
// MIO <disk> <KB per transfer> <transfers/s> <MB/s> (read and write together).
// Linux: MASTER <iface> <bond / bridge>: a member's traffic is counted again on its bond or bridge.
// Disk sizes, once: DSIZE <disk> <512-byte sectors> (Linux), MSIZE <disk> <number> <unit> (macOS diskutil, e.g. 500.3 GB).
const IO_CMD = `if [ "$(uname -s)" = Darwin ]; then
  s() { echo "TS $(perl -MTime::HiRes=time -e 'printf "%.3f", time')"; netstat -ibn | awk '$3 ~ /^<Link#/ {print "NET", $1, $(NF-4), $(NF-1), $(NF-6), $(NF-3), $(NF-5)+$(NF-2), 0}'; }
  diskutil list 2>/dev/null | awk '/[*]/ && $NF ~ /^disk[0-9]+$/ {for (i = 1; i <= NF; i++) if ($i ~ /^[*]/) {print "MSIZE", $NF, substr($i, 2), $(i+1); break}}'
  s
  iostat -d -K -c 2 -w 1 | awk 'NR==1{for(i=1;i<=NF;i++)n[i]=$i} NR>2{l=$0} END{split(l,v," "); for(i=1;i in n;i++) print "MIO", n[i], v[3*i-2], v[3*i-1], v[3*i]}'
  s
else
  B=" $(ls /sys/block 2>/dev/null | tr '\\n' ' ') "
  for f in /sys/class/net/*/speed; do v=$(cat "$f" 2>/dev/null) && echo "SPEED $(basename "$(dirname "$f")") $v"; done
  for d in $B; do [ -r "/sys/block/$d/size" ] && echo "DSIZE $d $(cat "/sys/block/$d/size")"; done
  for f in /sys/class/net/*/master; do [ -e "$f" ] && echo "MASTER $(basename "$(dirname "$f")") $(basename "$(readlink "$f")")"; done
  s() { echo "TS $(cut -d' ' -f1 /proc/uptime)"; tr ':' ' ' < /proc/net/dev | awk 'NR>2{print "NET", $1, $2, $10, $3, $11, $4+$12, $5+$13}'
    awk '/^Tcp:/{if(!h){for(i=1;i<=NF;i++)c[$i]=i;h=1}else print "TCP", $c["OutSegs"], $c["RetransSegs"]}' /proc/net/snmp 2>/dev/null
    awk -v b="$B" 'index(b, " "$3" "){print "DSK", $3, $4, $6, $7, $8, $10, $11, $13}' /proc/diskstats; }
  s; sleep 1; s
fi`;

// Not counted in the totals: loopback, and virtual interfaces that repeat traffic already counted on a real one
// (containers, bridges, overlay networks). Disks: no RAM / loop / optical, and device-mapper / md volumes, which repeat their member disks.
const VIRT_NET = /^(lo\d*|tun|utun|tap|wg|ipsec|nan|veth|docker|br-|virbr|cni|flannel|cali|kube-|vxlan|weave|gif|stf|anpi|awdl|llw|bridge|ap\d)/;
const SKIP_DISK = /^(loop|ram|zram|sr|fd|dm-|md)/;

function parseIo(stdout) {
  const snaps = [], mio = [], master = {}, speed = {}, dsize = {}; // dsize: disk -> bytes // mio: macOS iostat rows; master: interface -> its bond / bridge; speed: Mb/s
  for (const line of String(stdout).split('\n')) {
    const [tag, ...f] = line.trim().split(/\s+/);
    if (tag === 'TS') snaps.push({ t: Number(f[0]), net: {}, dsk: {}, tcp: null });
    else if (tag === 'NET' && snaps.length) snaps.at(-1).net[f[0].replace(/\*$/, '')] = f.slice(1, 7).map(x => Number(x) || 0); // macOS repeats a name per address: same counters
    else if (tag === 'TCP' && snaps.length && f.length === 2) snaps.at(-1).tcp = f.map(Number);
    else if (tag === 'SPEED' && Number(f[1]) > 0) speed[f[0]] = Number(f[1]);
    else if (tag === 'DSK' && snaps.length) snaps.at(-1).dsk[f[0]] = f.slice(1).map(Number);
    else if (tag === 'MIO' && f.length === 4) mio.push(f);
    else if (tag === 'MASTER' && f.length === 2) master[f[0]] = f[1];
    else if (tag === 'DSIZE' && Number(f[1]) > 0) dsize[f[0]] = Number(f[1]) * 512;
    else if (tag === 'MSIZE' && Number(f[1]) > 0) dsize[f[0]] = Number(f[1]) * ({ B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, PB: 1e15 }[f[2]] || 0) || undefined;
  }
  const empty = { interval: null, net: [], disks: [], netTotal: null, diskTotal: null };
  if (snaps.length < 2) return empty;
  const [a, b] = snaps.slice(-2), dt = b.t - a.t > 0 ? b.t - a.t : 1;
  const rate = (x, y) => Math.max(0, (y - x) / dt); // a counter that went back (reset / wrapped) reads as 0
  const net = Object.keys(b.net).filter(n => a.net[n] && !/^lo\d*$/.test(n))
    .map(n => {
      const [rx, tx, rxp, txp, errs, drops] = a.net[n].map((x, i) => rate(x, b.net[n][i] ?? x));
      const mbps = speed[n] || null; // full duplex: each direction has the whole link
      return { name: n, rx, tx, pps: rxp + txp, errs, drops, speed: mbps, util: mbps ? Math.min(100, (Math.max(rx, tx) * 8) / (mbps * 1e6) * 100) : null,
        virtual: VIRT_NET.test(n), master: master[n] || null, total: b.net[n][0] + b.net[n][1] };
    })
    .filter(x => x.total > 0) // never used (down, or not plugged in)
    .map(({ total, ...x }) => x)
    .sort((x, y) => x.virtual - y.virtual || !!x.master - !!y.master || (y.rx + y.tx) - (x.rx + x.tx) || x.name.localeCompare(y.name));
  const real = net.filter(x => !x.virtual && !x.master);
  let disks = Object.keys(b.dsk).filter(n => a.dsk[n] && !SKIP_DISK.test(n)).map(n => {
    const [r0, rs0, rm0, w0, ws0, wm0, busy0] = a.dsk[n], [r1, rs1, rm1, w1, ws1, wm1, busy1] = b.dsk[n];
    const ios = (r1 - r0) + (w1 - w0);
    return { name: n, rps: rate(r0, r1), wps: rate(w0, w1), rbs: rate(rs0 * 512, rs1 * 512), wbs: rate(ws0 * 512, ws1 * 512),
      await: ios > 0 ? ((rm1 - rm0) + (wm1 - wm0)) / ios : 0, util: Math.min(100, Math.max(0, (busy1 - busy0) / (dt * 1000) * 100)) };
  });
  if (mio.length) disks = mio.filter(([n]) => !SKIP_DISK.test(n)).map(([n, kbt, tps, mbs]) => ({
    name: n, tps: Number(tps) || 0, bs: (Number(mbs) || 0) * 1048576, kbt: Number(kbt) || 0 }));
  for (const d of disks) d.size = dsize[d.name] || null; // bytes; null = unknown
  disks.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
  const sum = (list, k) => list.reduce((s, x) => s + (x[k] || 0), 0);
  return {
    interval: dt, net, disks,
    netTotal: { rx: sum(real, 'rx'), tx: sum(real, 'tx'), pps: sum(real, 'pps'), errs: sum(real, 'errs'), drops: sum(real, 'drops'),
      // TCP segments sent again because the first copy was lost: packet loss on the server's real traffic (Linux)
      retrans: a.tcp && b.tcp ? (b.tcp[0] > a.tcp[0] ? Math.max(0, b.tcp[1] - a.tcp[1]) / (b.tcp[0] - a.tcp[0]) * 100 : 0) : null },
    diskTotal: mio.length ? { bs: sum(disks, 'bs'), tps: sum(disks, 'tps') }
      : { rbs: sum(disks, 'rbs'), wbs: sum(disks, 'wbs'), rps: sum(disks, 'rps'), wps: sum(disks, 'wps'), util: disks.length ? Math.max(...disks.map(d => d.util)) : 0 },
  };
}

// Network quality from the server: 10 pings, 0.2 s apart (about 2 s). target: a host name / IP the caller checked
// ('' = the server's default gateway). TARGET <host>, AUTO when it was looked up, then ping's own output.
const PING_TARGET = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/;
const PING_CMD = target => `t=${PING_TARGET.test(target || '') ? target : ''}
if [ -z "$t" ]; then
  if [ "$(uname -s)" = Darwin ]; then t=$(route -n get default 2>/dev/null | awk '/gateway:/{print $2}')
  else t=$(ip route show default 2>/dev/null | awk '{print $3; exit}'); [ -n "$t" ] || t=$(route -n 2>/dev/null | awk '$1=="0.0.0.0"{print $2; exit}'); fi
  echo AUTO
fi
echo "TARGET $t"
[ -n "$t" ] || exit 0
if [ "$(uname -s)" = Darwin ]; then ping -c 10 -i 0.2 -t 5 "$t" 2>&1; else ping -c 10 -i 0.2 -w 5 "$t" 2>&1; fi
true`;

// Latency = average round trip; jitter = average change between consecutive round trips (as RFC 3550 means it);
// loss = share of the pings without an answer.
function parsePing(stdout) {
  const lines = String(stdout).split('\n');
  const target = (lines.find(l => l.startsWith('TARGET ')) || '').slice(7).trim() || null;
  const auto = lines.includes('AUTO');
  const times = lines.map(l => l.match(/bytes from .*time[=<]\s*([\d.]+)\s*ms/)).filter(Boolean).map(m => Number(m[1]));
  const sum = lines.map(l => l.match(/(\d+) packets transmitted, (\d+) (?:packets )?received/)).find(Boolean);
  const out = { target, auto, sent: null, received: null, loss: null, min: null, avg: null, max: null, jitter: null, error: null };
  if (!target) return { ...out, error: 'No default gateway: choose a target to ping.' };
  if (!sum) {
    const first = lines.find(l => l.trim() && !/^(TARGET|AUTO)\b/.test(l) && !/^PING /.test(l));
    return { ...out, error: first ? first.replace(/^ping:\s*/, '').trim() : 'ping did not run (not installed?)' };
  }
  const sent = Number(sum[1]), received = Number(sum[2]);
  const avg = times.length ? times.reduce((s, x) => s + x, 0) / times.length : null;
  const jitter = times.length > 1 ? times.slice(1).reduce((s, x, i) => s + Math.abs(x - times[i]), 0) / (times.length - 1) : null;
  return { ...out, sent, received, loss: sent ? ((sent - received) / sent) * 100 : null,
    min: times.length ? Math.min(...times) : null, avg, max: times.length ? Math.max(...times) : null, jitter };
}

module.exports = { METRICS_CMD, parseMetrics, TOP_CMD, parseTop, IO_CMD, parseIo, PING_CMD, PING_TARGET, parsePing };
