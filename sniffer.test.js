const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { parseIfaces, buildFilter, captureCmd, parseStderr, StreamBuilder, PcapReader, decode, hexDump } = require('./sniffer');

const u16 = n => Buffer.from([n >> 8, n & 255]);
const eth = (type, body) => Buffer.concat([Buffer.from('0200000000010200000000020000', 'hex').subarray(0, 12), u16(type), body]);
const ip = (proto, body, src = [10, 0, 0, 1], dst = [10, 0, 0, 2]) =>
  Buffer.concat([Buffer.from([0x45, 0]), u16(20 + body.length), Buffer.from([0, 1, 0, 0, 64, proto, 0, 0, ...src, ...dst]), body]);
const udp = (sp, dp, d) => Buffer.concat([u16(sp), u16(dp), u16(8 + d.length), u16(0), d]);
const tcp = (sp, dp, fl, d = Buffer.alloc(0)) => Buffer.concat([u16(sp), u16(dp), Buffer.from([0, 0, 0, 1, 0, 0, 0, 2, 0x50, fl, 1, 0, 0, 0, 0, 0]), d]);
const qname = n => Buffer.concat([...n.split('.').map(l => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]);
const pcap = (pkts, link = 1) => {
  const h = Buffer.alloc(24); h.writeUInt32LE(0xa1b2c3d4, 0); h.writeUInt16LE(2, 4); h.writeUInt16LE(4, 6); h.writeUInt32LE(262144, 16); h.writeUInt32LE(link, 20);
  return Buffer.concat([h, ...pkts.flatMap(p => { const r = Buffer.alloc(16); r.writeUInt32LE(1700000000, 0); r.writeUInt32LE(500000, 4); r.writeUInt32LE(p.length, 8); r.writeUInt32LE(p.length, 12); return [r, p]; })]);
};

test('filter: EranTerm\'s own SSH connection is always left out', () => {
  assert.strictEqual(buildFilter('', '10.1.1.5 51000 10.1.1.9 22'), 'not (host 10.1.1.5 and tcp port 51000 and tcp port 22)');
  assert.strictEqual(buildFilter('port 80 or port 443', 'fe80::1%eth0 51000 fe80::2 2222'), '(port 80 or port 443) and not (host fe80::1 and tcp port 51000 and tcp port 2222)');
  assert.strictEqual(buildFilter('icmp', '', 2200), '(icmp) and not tcp port 2200');
  assert.strictEqual(buildFilter('', '$(reboot) 1 x 2'), 'not tcp port 22');
  assert.throws(() => buildFilter('port 80\nreboot', ''), /one line/);
});

test('command: the interface is checked and the filter quoted', () => {
  assert.throws(() => captureCmd({ iface: 'eth0; reboot', filter: '' }), /Unexpected interface/);
  assert.throws(() => captureCmd({ iface: '-w', filter: '' }), /Unexpected interface/);
  assert.match(captureCmd({ iface: 'eth0', filter: "x'; reboot #" }), /'x'\\''; reboot #' <\/dev\/null/);
});

test('interfaces: default first, no duplicates, how to install tcpdump', () => {
  assert.deepStrictEqual(parseIfaces('IF en0\nIF lo0\nIF en0\nTCPDUMP\nSSH 1.2.3.4 5 6.7.8.9 22\n'), { ifaces: ['en0', 'lo0'], tcpdump: true, install: '', ssh: '1.2.3.4 5 6.7.8.9 22' });
  assert.strictEqual(parseIfaces('IF any\nPM apt-get\nSSH \n').install, 'apt-get install tcpdump');
});

test('stderr: normal notes are not errors', () => {
  assert.deepStrictEqual(parseStderr('tcpdump: listening on eth0, link-type EN10MB (Ethernet), snapshot length 262144 bytes\n5 packets captured\n9 packets received by filter\n3 packets dropped by kernel\n'), { dropped: 3, error: '' });
  assert.strictEqual(parseStderr("tcpdump: can't parse filter expression: syntax error\n").error, "can't parse filter expression: syntax error");
});

test('pcap: packets split anywhere give the same result, and offsets point at their data', () => {
  const a = eth(0x0800, ip(17, udp(1000, 2000, Buffer.from('hello')))), b = eth(0x0800, ip(6, tcp(1, 2, 2)));
  const file = pcap([a, b]);
  for (const step of [1, 7, 40, 10000]) {
    const r = new PcapReader(), got = [];
    for (let i = 0; i < file.length; i += step) got.push(...r.push(file.subarray(i, i + step)));
    assert.strictEqual(got.length, 2);
    assert.deepStrictEqual(file.subarray(got[1].off, got[1].off + got[1].cap), b);
    assert.strictEqual(got[0].ts, 1700000000.5);
    assert.strictEqual(r.head.link, 1);
  }
  assert.throws(() => new PcapReader().push(Buffer.from('Welcome to this server, friend!')), /other than a packet capture/);
});

test('decode: DNS, TCP flags, HTTP, TLS server name, ARP, ICMP, IPv6', () => {
  const q = Buffer.concat([Buffer.from('123401000001000000000000', 'hex'), qname('example.com'), u16(1), u16(1)]);
  const d = decode(eth(0x0800, ip(17, udp(5000, 53, q))), 1);
  assert.deepStrictEqual([d.src, d.dst, d.proto, d.info], ['10.0.0.1:5000', '10.0.0.2:53', 'DNS', 'Query A example.com']);
  const ans = Buffer.concat([Buffer.from('123481800001000100000000', 'hex'), qname('example.com'), u16(1), u16(1), Buffer.from('c00c000100010000003c0004', 'hex'), Buffer.from([93, 184, 216, 34])]);
  assert.strictEqual(decode(eth(0x0800, ip(17, udp(53, 5000, ans))), 1).info, 'Response A example.com → 93.184.216.34');

  assert.strictEqual(decode(eth(0x0800, ip(6, tcp(1, 2, 0x12))), 1).info, '[SYN, ACK] Seq=1 Ack=2 Win=256 Len=0');
  assert.strictEqual(decode(eth(0x0800, ip(6, tcp(1, 2, 4))), 1).bad, true);
  const h = decode(eth(0x0800, ip(6, tcp(1, 80, 0x18, Buffer.from('GET /a HTTP/1.1\r\nHost: x.io\r\n\r\n')))), 1);
  assert.deepStrictEqual([h.proto, h.info], ['HTTP', 'GET /a HTTP/1.1 · x.io']);

  const name = Buffer.from('api.example.com'), ext = Buffer.concat([u16(0), u16(name.length + 5), u16(name.length + 3), Buffer.from([0]), u16(name.length), name]);
  const body = Buffer.concat([u16(0x303), Buffer.alloc(32), Buffer.from([0]), u16(2), u16(0x1301), Buffer.from([1, 0]), u16(ext.length), ext]);
  const hs = Buffer.concat([Buffer.from([1, 0]), u16(body.length), body]);
  assert.strictEqual(decode(eth(0x0800, ip(6, tcp(1, 443, 0x18, Buffer.concat([Buffer.from([22, 3, 1]), u16(hs.length), hs])))), 1).info, 'Client Hello · api.example.com');

  const arp = Buffer.concat([Buffer.from('0001080006040001020000000001', 'hex'), Buffer.from([10, 0, 0, 1]), Buffer.alloc(6), Buffer.from([10, 0, 0, 2])]);
  assert.strictEqual(decode(eth(0x0806, arp), 1).info, 'Who has 10.0.0.2? Tell 10.0.0.1');

  const v6 = Buffer.concat([Buffer.from([0x60, 0, 0, 0]), u16(8), Buffer.from([58, 64]), Buffer.from('20010db8000000000000000000000001', 'hex'), Buffer.from('fe800000000000000000000000000002', 'hex'), Buffer.from([128, 0, 0, 0, 0, 7, 0, 3])]);
  const s = decode(Buffer.concat([u16(0x86dd), Buffer.alloc(18), v6]), 276); // Linux "any"
  assert.deepStrictEqual([s.src, s.dst, s.proto, s.info], ['2001:db8::1', 'fe80::2', 'ICMPv6', 'Echo request id=7 seq=3']);
});

const str = s => Buffer.concat([u16(Buffer.byteLength(s)), Buffer.from(s)]);
const mq = (first, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from(b.length < 128 ? [first, b.length] : [first, (b.length & 127) | 128, b.length >> 7]), b]); };
const onPort = (port, d) => decode(eth(0x0800, ip(6, tcp(40000, port, 0x18, d))), 1);

test('MQTT: connect, publish, subscribe, several in one packet, versions 3.1.1 and 5', () => {
  const connect = mq(0x10, str('MQTT'), Buffer.from([4, 0xc2, 0, 60]), str('sensor-1'), str('bob'), str('secret'));
  const c = onPort(1883, connect);
  assert.deepStrictEqual([c.proto, c.info], ['MQTT', 'CONNECT sensor-1 · user bob']);
  assert.ok(!JSON.stringify(c).includes('secret')); // the password only shows in the raw bytes
  assert.strictEqual(onPort(2883, connect).proto, 'MQTT'); // a CONNECT is recognized on any port
  assert.strictEqual(onPort(1883, mq(0x10, str('MQTT'), Buffer.from([5, 2, 0, 60, 5, 0x11, 0, 0, 0, 9]), str('v5-client'))).info, 'CONNECT v5-client');
  assert.deepStrictEqual([onPort(1883, mq(0x20, Buffer.from([0, 0]))).info, onPort(1883, mq(0x20, Buffer.from([0, 5]))).bad], ['CONNACK accepted', true]);

  const pub = mq(0x30, str('home/temp'), Buffer.from('{"t": 21.5}'));
  assert.strictEqual(onPort(1883, pub).info, 'PUBLISH home/temp · {"t": 21.5}');
  assert.strictEqual(onPort(1883, mq(0x33, str('a/b'), u16(7), Buffer.from([0]), Buffer.from('on'))).info, 'PUBLISH a/b · on'); // QoS 1, v5
  assert.strictEqual(onPort(1883, mq(0x30, str('cam'), Buffer.from([0xff, 0xd8, 1, 2, 3]))).info, 'PUBLISH cam · 5 bytes of binary data');
  assert.strictEqual(onPort(1883, mq(0x82, u16(1), str('home/#'), Buffer.from([1]), str('x/+'), Buffer.from([0]))).info, 'SUBSCRIBE home/#, x/+');
  assert.strictEqual(onPort(1883, mq(0x82, u16(1), Buffer.from([0]), str('home/#'), Buffer.from([1]))).info, 'SUBSCRIBE home/#'); // v5
  assert.strictEqual(onPort(1883, mq(0xa2, u16(2), str('x/+'))).info, 'UNSUBSCRIBE x/+');
  const four = onPort(1883, Buffer.concat([pub, Buffer.from([0xc0, 0]), mq(0x40, u16(7)), Buffer.from([0xe0, 0])]));
  assert.strictEqual(four.info, 'PUBLISH home/temp · {"t": 21.5} | PINGREQ | PUBACK id=7 | +1 more');
  assert.strictEqual(four.layers.filter(l => l[0].startsWith('MQTT')).length, 4);
});

test('MQTT: a long message shows its first packet, and what follows stays TCP', () => {
  const long = mq(0x30, str('big'), Buffer.from('x'.repeat(3000)));
  assert.match(onPort(1883, long.subarray(0, 1400)).info, /^PUBLISH big · x{200}… \(continues in the next packet\)$/);
  assert.strictEqual(onPort(1883, long.subarray(1400, 2800)).proto, 'TCP');
  assert.strictEqual(onPort(1883, Buffer.from('0123456789, plain text')).proto, 'TCP'); // "0" looks like a PUBLISH
  const c = mq(0x10, str('MQTT'), Buffer.from([4, 0xc6, 0, 60]), str('id'), str('will'), str('bye'), str('u'), str('p'));
  for (let n = 0; n <= c.length; n++) onPort(1883, c.subarray(0, n)); // never throws
  for (let i = 0; i < 20000; i++) onPort(1883, require('node:crypto').randomBytes(1 + (i % 60)));
});

test('TCP stream: order, repeats, overlaps, gaps, number wrap and other connections', () => {
  const seg = (seq, data, back = false, syn = false) => ({ src: back ? 'B:80' : 'A:1', dst: back ? 'A:1' : 'B:80', tcp: { seq: seq >>> 0, syn, data: Buffer.from(data) } });
  const run = (list, max) => { const s = new StreamBuilder('A:1', 'B:80', max); list.forEach(x => s.add(x)); return s.result(); };
  const text = r => r.chunks.map(c => (c.parts || c.text != null ? `${c.fwd ? '>' : '<'}${c.text}` : `[${c.missing}]`)).join('');
  assert.strictEqual(text(run([seg(99, '', false, true), seg(499, '', true, true), seg(100, 'GET '), seg(107, 'x'), seg(104, '/ab'), seg(104, '/ab'), seg(500, 'OK', true), seg(106, 'bx!')])), '>GET /abx<OK>!');
  assert.strictEqual(text(run([seg(100, 'ab'), seg(110, 'cd'), { ...seg(102, 'zz'), src: 'C:9' }])), '>ab[8]>cd');
  assert.strictEqual(text(run([seg(-2, 'abcd'), seg(2, 'ef')])), '>abcdef');
  assert.strictEqual(text(run([seg(1, 'one'), seg(9000, '', false, true), seg(9001, 'two')])), '>onetwo');
  assert.deepStrictEqual([run([seg(1, 'abcdef')], 4).full, text(run([seg(1, 'abcdef')], 4))], [true, '>abcd']);
  assert.strictEqual(run([seg(1, 'a\r\nb\0\x1b[31m')]).chunks[0].text, 'a\nb..[31m');
});

test('decode: cut or hostile packets never throw or loop', () => {
  const loop = Buffer.concat([Buffer.from('123401000001000000000000', 'hex'), Buffer.from([0xc0, 12, 0, 1, 0, 1])]); // a name that points at itself
  const full = eth(0x0800, ip(17, udp(5000, 53, loop)));
  for (let n = 0; n <= full.length; n++) for (const link of [0, 1, 101, 113, 276, 999]) decode(full.subarray(0, n), link);
  assert.match(decode(full, 1).info, /incomplete packet/);
  assert.match(hexDump(Buffer.from('GET /\n')), /^0000 {2}47 45 54 20 2f 0a .*GET \/\.$/);
});

// The real script with a stand-in tcpdump: it must end when stdin closes (Stop / connection lost) and pass on tcpdump's own exit.
test('command: closing stdin ends tcpdump, and its failure comes through', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sniff-test-'));
  const run = async (body, closeAfter) => {
    fs.writeFileSync(path.join(dir, 'tcpdump'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const p = spawn('sh', ['-c', captureCmd({ iface: 'eth0', filter: 'x' })], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; if (closeAfter) p.stdin.end(); });
    p.stderr.on('data', d => (err += d));
    const code = await new Promise(r => p.on('close', r));
    return { out, err, code };
  };
  try {
    const pid = path.join(dir, 'pid');
    const a = await run(`echo $$ > '${pid}'; trap 'echo "0 packets dropped by kernel" >&2; exit 0' TERM; echo started; while :; do sleep 0.1; done`, true);
    assert.deepStrictEqual([a.out, a.code], ['started\n', 0]);
    assert.throws(() => process.kill(Number(fs.readFileSync(pid, 'utf8')), 0), /ESRCH/);
    const b = await run('echo "tcpdump: syntax error" >&2; exit 1', false); // ends by itself, stdin still open
    assert.deepStrictEqual([b.code, parseStderr(b.err).error], [1, 'syntax error']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
