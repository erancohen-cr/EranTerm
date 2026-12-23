const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { parseMetrics, TOP_CMD, parseTop } = require('./metrics');

test('parseTop: Linux and macOS uptime formats', () => {
  const linux = parseTop([
    'UPTIME  13:32:28 up 3 days,  2:01,  2 users,  load average: 0.52, 0.31, 0.12',
    'CORES 4',
    'PROC 1234 root     25.0  3.1 204800 java',
    'PROC  987 www-data  1.5  0.2   8192 nginx: worker',
  ].join('\n'));
  assert.deepStrictEqual(linux.load, [0.52, 0.31, 0.12]);
  assert.strictEqual(linux.uptime, '3 days,  2:01');
  assert.strictEqual(linux.cores, 4);
  assert.deepStrictEqual(linux.procs[0], { pid: 1234, user: 'root', cpu: 6.25, cpuCores: 0.25, mem: 3.1, rss: 204800 * 1024, command: 'java' });
  // 4574% from ps on a 64-core server = ~46 cores busy = 71.5% of the server
  assert.strictEqual(parseTop('CORES 64\nPROC 1 root 4574.0 1.0 100 java').procs[0].cpu, 4574 / 64);
  assert.strictEqual(linux.procs[1].command, 'nginx: worker');
  const mac = parseTop('UPTIME 15:17  up 8 mins, 3 users, load averages: 2.10 1.95 1.80\nCORES 10\n');
  assert.deepStrictEqual(mac.load, [2.1, 1.95, 1.8]);
  assert.strictEqual(mac.uptime, '8 mins');
  assert.deepStrictEqual(parseTop('garbage'),
    { uptime: '', load: null, cores: null, procs: [], swapTotal: null, swapUsed: null, memAvail: null });
  const sw = parseTop('SWAP 2147483648 1073741824\nMEMAVAIL 2630000000\n');
  assert.deepStrictEqual([sw.swapTotal, sw.swapUsed, sw.memAvail], [2147483648, 1073741824, 2630000000]);
});

// TOP_CMD targets Linux/macOS servers; Git Bash on Windows has no `uptime` or `ps -o`.
test('TOP_CMD runs on this machine', { skip: process.platform === 'win32' && 'needs a Unix shell' }, () => {
  const r = parseTop(execFileSync('sh', ['-c', TOP_CMD('cpu')]).toString());
  assert.ok(r.procs.length > 0 && r.procs.length <= 15);
  assert.ok(r.cores > 0);
  assert.ok(r.load && r.load.length === 3);
  assert.ok(Number.isFinite(r.swapTotal) && r.swapTotal >= 0); // macOS sysctl path on this machine
  const cpu = r.procs.map(p => p.cpu);
  assert.deepStrictEqual(cpu, [...cpu].sort((a, b) => b - a)); // sorted by CPU, descending
});

test('parseMetrics', () => {
  const out = [
    'cpu  100 0 100 700 100 0 0 0 0 0',
    'cpu  150 0 150 750 100 0 0 0 0 0', // +150 total, +50 idle → 67% busy
    'MEM 8000 2000',
    'DISK 100000 25000',
  ].join('\n');
  assert.deepStrictEqual(parseMetrics(out), {
    cpu: 67, memTotal: 8000, memUsed: 2000, diskTotal: 100000, diskUsed: 25000,
  });
  assert.strictEqual(parseMetrics('garbage').cpu, null);
});

test('parseMetrics macOS', () => {
  const m = parseMetrics('CPUIDLE 62.19\nMEM 25769803776 18765398016\nDISK 494332366848 306877767680\n');
  assert.strictEqual(m.cpu, 38);
  assert.strictEqual(m.memTotal, 25769803776);
  assert.strictEqual(m.diskUsed, 306877767680);
});

// Network / disk I/O: the Linux half of IO_CMD runs here on sample /proc files (paths swapped), then parseIo.
const { IO_CMD, parseIo, PING_CMD, parsePing } = require('./metrics');
const ioFixture = (dir, n) => {
  const fs = require('node:fs'), path = require('node:path');
  fs.mkdirSync(path.join(dir, 'block', 'sda'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'block', 'nvme0n1'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'block', 'loop0'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'block', 'sda', 'size'), '937703088\n'); // 480 GB in 512-byte sectors (no size file for nvme0n1)
  for (const i of ['eth0', 'eth2', 'bond0', 'docker0']) fs.mkdirSync(path.join(dir, 'net.d', i), { recursive: true });
  if (!n) { fs.symlinkSync('../bond0', path.join(dir, 'net.d', 'eth2', 'master')); fs.symlinkSync('../docker0', path.join(dir, 'net.d', 'docker0', 'x')); }
  fs.writeFileSync(path.join(dir, 'net.d', 'eth0', 'speed'), '1000\n'); // 1 Gb/s
  fs.writeFileSync(path.join(dir, 'net.d', 'docker0', 'speed'), '-1\n'); // unknown
  fs.writeFileSync(path.join(dir, 'snmp'), [
    'Tcp: RtoAlgorithm RtoMin RtoMax MaxConn ActiveOpens PassiveOpens AttemptFails EstabResets CurrEstab InSegs OutSegs RetransSegs InErrs OutRsts InCsumErrors',
    `Tcp: 1 200 120000 -1 10 20 0 0 5 1000 ${5000 + n * 2000} ${40 + n * 30} 0 0 0`,
    'Udp: InDatagrams NoPorts', 'Udp: 1 2'].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'uptime'), `${1000 + n * 2} 4000.00\n`); // 2 s between the snapshots
  fs.writeFileSync(path.join(dir, 'net'), [
    'Inter-|   Receive                                                |  Transmit',
    ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
    `    lo: ${5000 + n * 999}  10 0 0 0 0 0 0 ${5000 + n * 999} 10 0 0 0 0 0 0`,
    `  eth0:${1000000 + n * 200000} ${900 + n * 300} ${n * 4} ${n * 2} 0 0 0 0 ${2000000 + n * 50000} ${800 + n * 100} 0 ${n * 6} 0 0 0 0`,
    `docker0: ${300 + n * 4000} 3 0 0 0 0 0 0 ${300 + n * 4000} 3 0 0 0 0 0 0`,
    `  eth2: ${n * 600000} 9 0 0 0 0 0 0 ${n * 60000} 9 0 0 0 0 0 0`,
    ` bond0: ${n * 600000} 9 0 0 0 0 0 0 ${n * 60000} 9 0 0 0 0 0 0`,
    '  eth1:       0       0 0 0 0 0 0 0        0       0 0 0 0 0 0 0',
  ].join('\n') + '\n');
  // major minor name reads merged sectors ms writes merged sectors ms inflight ms_io weighted
  fs.writeFileSync(path.join(dir, 'diskstats'), [
    `   8       0 sda ${100 + n * 40} 0 ${2000 + n * 8192} ${50 + n * 80} ${200 + n * 60} 0 ${4000 + n * 4096} ${90 + n * 120} 0 ${10 + n * 500} 0`,
    `   8       1 sda1 ${100 + n * 40} 0 ${2000 + n * 8192} 50 200 0 4000 90 0 10 0`,
    `   7       0 loop0 5 0 10 1 0 0 0 0 0 1 0`,
    ` 259       0 nvme0n1 7 0 56 1 3 0 24 1 0 2 0`,
  ].join('\n') + '\n');
};
test('IO_CMD (Linux half) + parseIo: per-interface and per-disk rates', { skip: process.platform === 'win32' && 'needs a Unix shell' }, () => {
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'io-'));
  const linux = IO_CMD.slice(IO_CMD.indexOf('else\n') + 5, IO_CMD.lastIndexOf('fi'))
    .replaceAll('/sys/block', path.join(dir, 'block')).replaceAll('/sys/class/net', path.join(dir, 'net.d')).replaceAll('/proc/uptime', path.join(dir, 'uptime'))
    .replaceAll('/proc/net/dev', path.join(dir, 'net')).replaceAll('/proc/diskstats', path.join(dir, 'diskstats')).replaceAll('/proc/net/snmp', path.join(dir, 'snmp'))
    .replace('s; sleep 1; s', 's; node -e "$FIX" 1; s'); // the second snapshot sees the counters after "2 s"
  ioFixture(dir, 0);
  const out = execFileSync('sh', ['-c', linux], { env: { ...process.env, FIX: `(${ioFixture})(${JSON.stringify(dir)}, 1)` } }).toString();
  fs.rmSync(dir, { recursive: true, force: true });
  const r = parseIo(out);
  assert.strictEqual(r.interval, 2);
  // no lo, no never-used eth1; bond / bridge members, then virtual ones last
  assert.deepStrictEqual(r.net.map(x => [x.name, x.master, x.virtual]), [['bond0', null, false], ['eth0', null, false], ['eth2', 'bond0', false], ['docker0', null, true]]);
  const eth0 = r.net[1];
  assert.deepStrictEqual([eth0.rx, eth0.tx, eth0.pps, eth0.errs, eth0.drops, eth0.speed], [100000, 25000, 200, 2, 4, 1000]);
  assert.strictEqual(eth0.util, 100000 * 8 / 1e9 * 100); // busier direction / link speed
  assert.strictEqual(r.net[3].speed, null); // -1 = unknown
  // eth0 + bond0: eth2 (in bond0) and docker0 aren't counted twice; 60 of 4000 segments sent again = 1.5 %
  assert.deepStrictEqual(r.netTotal, { rx: 400000, tx: 55000, pps: 200, errs: 2, drops: 4, retrans: 1.5 });
  assert.deepStrictEqual(r.disks.map(x => x.name), ['nvme0n1', 'sda']); // whole disks only: no sda1, no loop0
  const sda = r.disks[1];
  assert.deepStrictEqual([sda.size, r.disks[0].size], [937703088 * 512, null]);
  assert.deepStrictEqual([sda.rps, sda.wps, sda.rbs, sda.wbs], [20, 30, 8192 * 512 / 2, 4096 * 512 / 2]);
  assert.strictEqual(sda.await, (80 + 120) / (40 + 60));
  assert.strictEqual(sda.util, 25); // 500 ms busy in 2 s
  assert.strictEqual(r.diskTotal.util, 25);
});
test('parseIo: macOS iostat rows, and too little output', () => {
  const r = parseIo('MSIZE disk0 500.3 GB\nTS 10.0\nNET en0 1000 500 10 10 0 0\nNET en0 1000 500 10 10 0 0\nNET utun1 9 9\nMIO disk0 40.33 48 1.88\nMIO disk4 0.00 0 0.00\nTS 11.0\nNET en0 3000 1500 30 20 1 0\nNET utun1 99 99\nNET nan0* 5 5\n');
  assert.deepStrictEqual(r.net.map(x => [x.name, x.rx, x.tx, x.virtual]), [['en0', 2000, 1000, false], ['utun1', 90, 90, true]]);
  assert.deepStrictEqual(r.disks[0], { name: 'disk0', tps: 48, bs: 1.88 * 1048576, kbt: 40.33, size: 500.3e9 });
  assert.strictEqual(r.disks[1].size, null);
  assert.deepStrictEqual(r.diskTotal, { bs: 1.88 * 1048576, tps: 48 });
  assert.deepStrictEqual([r.net[0].pps, r.net[0].errs, r.net[0].speed, r.net[0].util, r.netTotal.retrans], [30, 1, null, null, null]); // macOS: no link speed / TCP counters
  assert.deepStrictEqual(parseIo('TS 1\n'), { interval: null, net: [], disks: [], netTotal: null, diskTotal: null });
  assert.strictEqual(parseIo('TS 5\nNET e 100 100\nTS 6\nNET e 50 50\n').net.length, 1); // counter went back: rate 0, not negative
  assert.deepStrictEqual(parseIo('TS 5\nNET e 100 100\nTS 6\nNET e 50 50\n').netTotal, { rx: 0, tx: 0, pps: 0, errs: 0, drops: 0, retrans: null });
});
test('parsePing: Linux and macOS output, loss, jitter, errors; PING_CMD only takes a plain host', () => {
  const linux = parsePing(['TARGET 10.0.0.1', 'AUTO', 'PING 10.0.0.1 (10.0.0.1) 56(84) bytes of data.',
    '64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=1.00 ms', '64 bytes from 10.0.0.1: icmp_seq=2 ttl=64 time=3.00 ms',
    '64 bytes from 10.0.0.1: icmp_seq=4 ttl=64 time=2.00 ms', '', '--- 10.0.0.1 ping statistics ---',
    '4 packets transmitted, 3 received, 25% packet loss, time 603ms', 'rtt min/avg/max/mdev = 1.000/2.000/3.000/0.816 ms'].join('\n'));
  assert.deepStrictEqual(linux, { target: '10.0.0.1', auto: true, sent: 4, received: 3, loss: 25, min: 1, avg: 2, max: 3, jitter: 1.5, error: null });
  const mac = parsePing('TARGET example.com\n64 bytes from 1.2.3.4: icmp_seq=0 ttl=55 time=20.5 ms\n1 packets transmitted, 1 packets received, 0.0% packet loss\n');
  assert.deepStrictEqual([mac.auto, mac.loss, mac.avg, mac.jitter], [false, 0, 20.5, null]);
  assert.strictEqual(parsePing('TARGET 10.9.9.9\n10 packets transmitted, 0 received, 100% packet loss, time 9ms\n').loss, 100);
  assert.strictEqual(parsePing('TARGET bad.invalid\nping: bad.invalid: Name or service not known\n').error, 'bad.invalid: Name or service not known');
  assert.match(parsePing('AUTO\nTARGET \n').error, /No default gateway/);
  assert.strictEqual(PING_CMD('x; rm -rf /').split('\n')[0], 't=');
  assert.strictEqual(PING_CMD('db-1.example.com').split('\n')[0], 't=db-1.example.com');
});
test('IO_CMD runs on this machine', { skip: process.platform === 'win32' && 'needs a Unix shell' }, () => {
  const r = parseIo(execFileSync('sh', ['-c', IO_CMD]).toString());
  assert.ok(r.interval > 0.5 && r.interval < 5, `interval ${r.interval}`);
  assert.ok(r.disks.length > 0 && r.netTotal);
});

// The Linux half of TOP_CMD (CPU per process over the last second from /proc/PID/stat) on sample files.
// Regression: "print d > 0 ? d : 1" is an awk syntax error (">" redirects), the interval came out empty and every
// server showed "No process list".
test('TOP_CMD (Linux sampler) lists processes with their CPU over the last second', { skip: process.platform === 'win32' && 'needs a Unix shell' }, () => {
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'top-'));
  const pid = String(process.pid); // a real pid, so ps (run for real) has a row for it
  const write = n => { // 20 + 30 ticks more after "2 s": 25 ticks/s = 25 % of one core at 100 Hz
    fs.mkdirSync(path.join(dir, pid), { recursive: true });
    fs.writeFileSync(path.join(dir, pid, 'stat'), `${pid} (node (worker)) S 1 1 1 0 -1 0 0 0 0 0 ${100 + n * 20} ${200 + n * 30} 0 0 20 0 1 0\n`);
    fs.writeFileSync(path.join(dir, 'uptime'), `${50 + n * 2}.00 10.00\n`);
    fs.mkdirSync(path.join(dir, 'self'), { recursive: true }); fs.writeFileSync(path.join(dir, 'self', 'stat'), 'x\n');
  };
  write(0);
  const cmd = TOP_CMD('cpu').replaceAll('/proc/', dir + '/').replace('sleep 1', `node -e 'require("fs").writeFileSync(${JSON.stringify(path.join(dir, pid, 'stat'))}, ${JSON.stringify(`${pid} (node (worker)) S 1 1 1 0 -1 0 0 0 0 0 120 230 0 0 20 0 1 0\n`)}); require("fs").writeFileSync(${JSON.stringify(path.join(dir, 'uptime'))}, "52.00 10.00\\n")'`);
  const out = execFileSync('sh', ['-c', cmd], { cwd: dir }).toString();
  const left = fs.readdirSync(dir).filter(f => !['self', 'uptime', pid].includes(f));
  fs.rmSync(dir, { recursive: true, force: true });
  const p = parseTop(out).procs.find(x => String(x.pid) === pid);
  assert.ok(p, 'the process is listed:\n' + out);
  assert.strictEqual(p.cpuCores, 0.25);
  assert.deepStrictEqual(left, [], 'no stray files written'); // e.g. awk "print x > y" makes a file
});
