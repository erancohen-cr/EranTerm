const test = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { toFilters, PROBE_CMD, probeProblem, recordCmd, stopCmd, winError, WinFeed, PcapngReader, pcapHeader, pcapRecord, deduper, ownPacket } = require('./pktmon');
const { PcapReader } = require('./sniffer');

const block = (type, body) => { const n = body.length + (-body.length & 3) + 12, b = Buffer.alloc(n); b.writeUInt32LE(type, 0); b.writeUInt32LE(n, 4); body.copy(b, 8); b.writeUInt32LE(n, n - 4); return b; };
const shb = block(0x0a0d0d0a, Buffer.from('4d3c2b1a01000000ffffffffffffffff', 'hex'));
const idb = tsresol => block(1, Buffer.concat([Buffer.from([1, 0, 0, 0, 0, 0, 4, 0]), tsresol ? Buffer.from([9, 0, 1, 0, tsresol, 0, 0, 0, 0, 0, 0, 0]) : Buffer.alloc(0)]));
const epb = (ticks, data) => { const h = Buffer.alloc(20); h.writeUInt32LE(Number(BigInt(ticks) >> 32n), 4); h.writeUInt32LE(Number(BigInt(ticks) & 0xffffffffn), 8); h.writeUInt32LE(data.length, 12); h.writeUInt32LE(data.length, 16); return block(6, Buffer.concat([h, data])); };

test('filter: common tcpdump words become pktmon filters, anything else is refused', () => {
  assert.deepStrictEqual(toFilters(''), []);
  assert.deepStrictEqual(toFilters('tcp port 80 or tcp port 443'), [['-t', 'TCP', '-p', '80'], ['-t', 'TCP', '-p', '443']]);
  assert.deepStrictEqual(toFilters('udp and host 10.0.0.5 and port 53'), [['-t', 'UDP', '-i', '10.0.0.5', '-p', '53']]);
  assert.deepStrictEqual(toFilters('icmp or icmp6 or tcp syn or arp or net 10.0.0.0/24'), [['-t', 'ICMP'], ['-t', 'ICMPv6'], ['-t', 'TCP', 'SYN'], ['-d', 'ARP'], ['-i', '10.0.0.0/24']]);
  for (const f of ['not port 22', '(port 80)', 'port 80; reboot', 'host $(x)', 'port 99999', 'host web1', 'tcp and udp', 'port 1 and port 2 and port 3', 'port 80 or']) assert.throws(() => toFilters(f), /On Windows a filter/, f);
});

test('commands fit in cmd.exe\'s line limit, also with the longest filter', () => {
  const most = Array(32).fill('tcp port 65535 and host 100.100.100.100').join(' or ');
  assert.ok(recordCmd(toFilters('tcp port 80 or tcp port 443')).length < 8000);
  assert.throws(() => recordCmd(toFilters(most)), /too long/);
});

test('pcapng: read in pieces, nanosecond and microsecond clocks, and written back as pcap', () => {
  const a = Buffer.from('first packet!'), b = Buffer.from('second');
  for (const [res, ticks] of [[0, 1700000000500000n], [9, 1700000000500000000n], [7, 17000000005000000n]]) {
    const file = Buffer.concat([shb, idb(res), epb(ticks, a), block(5, Buffer.alloc(12)), epb(ticks, b)]); // block 5 (statistics) is skipped
    for (const step of [1, 13, 9999]) {
      const r = new PcapngReader(), got = [];
      for (let i = 0; i < file.length; i += step) got.push(...r.push(file.subarray(i, i + step)));
      assert.deepStrictEqual(got.map(p => p.data.toString()), ['first packet!', 'second']);
      assert.ok(Math.abs(got[0].ts - 1700000000.5) < 1e-5);
      const back = new PcapReader().push(Buffer.concat([pcapHeader(1), ...got.map(pcapRecord)]));
      assert.deepStrictEqual(back.map(p => p.data.toString()), ['first packet!', 'second']);
      assert.ok(Math.abs(back[1].ts - 1700000000.5) < 1e-5);
    }
  }
  assert.throws(() => new PcapngReader().push(Buffer.from('hello, this is not it')), /other than a packet capture/);
});

test('the same packet seen at two adapters counts once, a later repeat counts again', () => {
  const f = deduper(), p = (ts, s) => ({ ts, data: Buffer.from(s) });
  assert.deepStrictEqual([f(p(1, 'x')), f(p(1.0002, 'x')), f(p(1.0003, 'y')), f(p(1.5, 'x'))], [true, false, true, true]);
});

test('own SSH connection, errors and requirements', () => {
  const own = ownPacket('10.0.0.9 51000 10.0.0.1 22');
  assert.ok(own({ src: '10.0.0.1:22', dst: '10.0.0.9:51000' }) && own({ src: '10.0.0.9:51000', dst: '10.0.0.1:22' }));
  assert.ok(!own({ src: '10.0.0.9:51001', dst: '10.0.0.1:22' }) && !ownPacket('')({ src: '', dst: '' }));
  assert.strictEqual(probeProblem('PKTMON\r\nADMIN\r\n'), '');
  assert.match(probeProblem('PKTMON\r\n'), /administrator/);
  assert.match(probeProblem('ADMIN\r\n'), /no pktmon/);
  assert.match(winError('NO_PCAPNG Unknown command\r\n'), /can't convert/);
});

// The real scripts in PowerShell (where it is installed) with stand-in pktmon.exe / logman.exe.
const pwsh = process.platform !== 'win32' && spawnSync('pwsh', ['-v']).status === 0;
const scriptTest = (name, fn) => test(`script: ${name}`, { skip: !pwsh, timeout: 40000, concurrency: true }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pktmon-test-')), tmp = path.join(dir, 'temp'), log = path.join(dir, 'log'), work = path.join(tmp, 'eranterm-sniffer');
  const file = Buffer.concat([shb, idb(0), epb(1700000000000000n, Buffer.from('packet'))]), kids = [];
  fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(dir, 'cap'), file);
  // OLD=1: knows only the older words, OLD=2: can't convert. BUSY=1: someone else is recording.
  fs.writeFileSync(path.join(dir, 'pktmon.exe'), `#!/bin/sh
echo "$*" >> '${log}'
case "$1 $2" in
"start --capture") [ "$OLD" ] && { echo "Unknown parameter"; exit 1; }; : > c.etl;;
"start --etw") : > c.etl;;
"etl2pcap c.etl") [ "$OLD" ] && { echo "Unknown command"; exit 1; }; cp '${dir}/cap' "$4";;
"pcapng c.etl") [ "$OLD" = 2 ] && { echo "Unknown command"; exit 1; }; cp '${dir}/cap' "$4";;
esac`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'logman.exe'), '#!/bin/sh\n[ "$BUSY" ]', { mode: 0o755 });
  const start = (cmd, env = {}) => {
    const p = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand', cmd.split(' ').pop()], { env: { ...process.env, ...env, TEMP: tmp, PATH: `${dir}:${process.env.PATH}`, SSH_CONNECTION: '1.1.1.1 5 2.2.2.2 22' } });
    kids.push(p);
    return p;
  };
  const run = async (env, stop, opts) => {
    const p = start(recordCmd(toFilters('tcp port 80 or port 53'), opts), env), feed = new WinFeed(), got = [];
    let told = false, err = '';
    p.stderr.on('data', d => (err += d));
    p.stdout.on('data', d => { got.push(...feed.push(d.toString())); if (feed.ssh && !told) { told = true; stop(p); } });
    const code = await new Promise(r => p.on('exit', r));
    return { code, err, feed, data: Buffer.concat(got) };
  };
  const press = drop => () => start(stopCmd(drop));
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n');
  const clean = () => assert.ok(calls().slice(-2).join() === 'stop,filter remove' && !fs.existsSync(work));
  try { await fn({ run, press, calls, clean, file, log, work }); }
  finally { for (const k of kids) k.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); }
});

scriptTest('records, stops, converts, sends and cleans up', async ({ run, press, calls, clean, file }) => {
  const a = await run({}, press(false));
  assert.deepStrictEqual([a.code, a.err, a.feed.ssh, a.feed.ended], [0, '', '1.1.1.1 5 2.2.2.2 22', true]);
  assert.deepStrictEqual(a.data, file);
  assert.deepStrictEqual(calls(), ['filter remove', 'filter add -t TCP -p 80', 'filter add -p 53', 'start --capture --comp nics --pkt-size 0 --file-name c.etl --file-size 100', 'stop', 'etl2pcap c.etl --out c.pcapng', 'stop', 'filter remove']);
  clean();
});
scriptTest('older pktmon words', async ({ run, press, calls, clean, file }) => {
  assert.deepStrictEqual((await run({ OLD: '1' }, press(false))).data, file);
  assert.ok(calls().includes('start --etw -p 0 -f c.etl -s 100'));
  clean();
});
scriptTest('a pktmon that cannot convert says so', async ({ run, press, clean }) => {
  assert.match(winError((await run({ OLD: '2' }, press(false))).err), /can't convert/);
  clean();
});
scriptTest('thrown away, or connection lost: nothing is converted, and it ends', async ({ run, press, calls, clean }) => {
  const drop = await run({}, press(true));
  assert.deepStrictEqual([drop.code, drop.data.length], [0, 0]);
  clean();
  await run({}, p => { p.stdout.destroy(); p.stdin.end(); });
  assert.ok(!calls().some(l => /etl2pcap/.test(l)));
  clean();
});
scriptTest('time limit, and what a crash left is cleared', async ({ run, calls, clean, work }) => {
  fs.mkdirSync(work); fs.writeFileSync(path.join(work, 'pid'), '999999');
  assert.strictEqual((await run({}, () => {}, { seconds: 1 })).feed.ended, true);
  assert.strictEqual(calls()[0], 'stop');
  clean();
});
scriptTest('someone else\'s recording is not touched', async ({ run, log }) => {
  assert.match((await run({ BUSY: '1' }, () => {})).err, /already recording/);
  assert.ok(!fs.existsSync(log));
  const parse = spawnSync('pwsh', ['-NoProfile', '-Command', `$e=$null;[void][Management.Automation.Language.Parser]::ParseInput([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${PROBE_CMD.split(' ').pop()}')),[ref]$null,[ref]$e);$e.Count`]);
  assert.strictEqual(parse.stdout.toString().trim(), '0');
});
