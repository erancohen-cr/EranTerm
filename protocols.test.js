const test = require('node:test');
const assert = require('node:assert');
const sniffer = require('./sniffer');

const B = (...x) => Buffer.concat(x.map(v => (typeof v === 'string' ? Buffer.from(v, 'latin1') : typeof v === 'number' ? Buffer.from([v]) : Buffer.from(v))));
const n16 = n => [n >> 8 & 255, n & 255], n32 = n => [n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255], l16 = n => n16(n).reverse(), l32 = n => n32(n).reverse();
const u16s = s => Buffer.from(s, 'utf16le');
const packet = (udp, sp, dp, d) => {
  const h = udp ? B(n16(sp), n16(dp), n16(8 + d.length), [0, 0]) : B(n16(sp), n16(dp), n32(1), n32(1), [0x50, 0x18, 1, 0, 0, 0, 0, 0]);
  return B(Buffer.alloc(12, 2), [8, 0, 0x45, 0], n16(20 + h.length + d.length), [0, 1, 0, 0, 64, udp ? 17 : 6, 0, 0, 10, 0, 0, 1, 10, 0, 0, 2], h, d);
};
const pg = (t, ...d) => { const b = B(...d); return B(t, n32(b.length + 4), b); };
const my = (seq, ...d) => { const b = B(...d); return B([b.length & 255, b.length >> 8, 0, seq], b); };
const doc = (...f) => { const b = B(...f, 0); return B(l32(b.length + 4), b); };
const bs = (k, v) => B(2, k, 0, l32(v.length + 1), v, 0), bi = (k, v) => B(16, k, 0, l32(v)), bd = (k, d) => B(3, k, 0, d), bf = (k, v) => { const b = Buffer.alloc(8); b.writeDoubleLE(v); return B(1, k, 0, b); };
const msg = (resp, d) => B(l32(21 + d.length), l32(7), l32(resp), l32(2013), l32(0), 0, d);
const tlv = (t, ...d) => { const b = B(...d); return B(t, b.length < 128 ? b.length : [0x82, ...n16(b.length)], b); };
const seq = (...d) => tlv(0x30, ...d), oct = s => tlv(4, s), i = n => tlv(2, n), en = n => tlv(10, n);
const ld = (id, op) => seq(i(id), op);
const gs = s => tlv(0x1b, s), ctx = (n, ...d) => tlv(0xa0 + n, ...d), princ = (...s) => seq(ctx(0, i(1)), ctx(1, seq(...s.map(gs)))), time = s => tlv(0x18, s);
const krb = b => B(n32(b.length), b);
const smb = (cmd, reply, status, body) => { const h = Buffer.alloc(64); h.write('\xfeSMB', 'latin1'); h.writeUInt16LE(64, 4); h.writeUInt32LE(status, 8); h.writeUInt16LE(cmd, 12); h.writeUInt32LE(reply ? 1 : 0, 16); return B(0, 0, n16(64 + body.length), h, body); };
const share = u16s('\\\\files\\hr'), file = u16s('pay\\2026.xlsx');
const ssh = (t, ...d) => { const p = B(t, ...d), pad = 8 - (p.length + 5) % 8 + (8 - (p.length + 5) % 8 < 4 ? 8 : 0); return B(n32(p.length + pad + 1), pad, p, Buffer.alloc(pad)); };
const names = s => B(n32(s.length), s);
const oid1 = tlv(6, [0x2b, 6, 1, 2, 1, 1, 5, 0]); // 1.3.6.1.2.1.1.5.0
const pdu = (t, err, val) => seq(i(1), oct('public'), tlv(t, i(9), i(err), i(0), seq(seq(oid1, val))));
const dhcp = (op, your, ...o) => { const h = Buffer.alloc(236); h[0] = op; h[1] = 1; h[2] = 6; h.set(your, 16); h.set([2, 0, 0, 0, 0, 9], 28); return B(h, n32(0x63825363), ...o, 255); };

// [protocol, client to server?, server port, data, what the list shows, UDP?]
const CASES = [
  ['PostgreSQL', 1, 5432, B(n32(8), n32(80877103)), 'Asks for TLS'],
  ['PostgreSQL', 1, 5432, (d => B(n32(d.length + 4), d))(B(n32(196608), 'user\0ann\0database\0shop\0\0')), 'Connect user=ann database=shop'],
  ['PostgreSQL', 1, 5432, pg('p', 's3cret\0'), 'Password'],
  ['PostgreSQL', 1, 5432, pg('Q', 'select *\n  from orders\0'), 'Query select * from orders'],
  ['PostgreSQL', 1, 5432, B(pg('P', 'st1\0', 'select $1\0', [0, 0]), pg('S')), 'Parse select $1 | Sync'],
  ['PostgreSQL', 0, 5432, B(pg('T', n16(1), 'id\0', Buffer.alloc(18)), pg('D', n16(1), n32(1), '7'), pg('D', n16(1), n32(1), '8'), pg('C', 'SELECT 2\0'), pg('Z', 'I')), 'Columns (1) id | 2 rows | Done SELECT 2 | +1 more'],
  ['PostgreSQL', 0, 5432, pg('E', 'SERROR\0C42P01\0Mrelation "x" does not exist\0\0'), 'Error relation "x" does not exist', 0, true],
  ['MySQL', 0, 3306, my(0, 10, '8.0.36\0', l32(5), '12345678\0', Buffer.alloc(31), '123456789012\0'), 'Server greeting 8.0.36'],
  ['MySQL', 1, 3306, my(1, l32(0x0200 | 0x8000), l32(1 << 24), 33, Buffer.alloc(23), 'ann\0', 20, Buffer.alloc(20, 7)), 'Login ann'],
  ['MySQL', 1, 3306, my(0, 3, 'select 1'), 'Query select 1'],
  ['MySQL', 1, 3306, my(0, 3, 0, 1, 'select 2'), 'Query select 2'],
  ['MySQL', 0, 3306, my(1, 255, l16(1146), '#42S02', "Table 'a.b' doesn't exist"), "Error 1146 Table 'a.b' doesn't exist", 0, true],
  ['Redis', 1, 6379, B('*3\r\n$3\r\nSET\r\n$6\r\ncart:1\r\n$5\r\nhello\r\n*1\r\n$4\r\nPING\r\n'), 'SET cart:1 hello | PING'],
  ['Redis', 1, 6379, B('*2\r\n$4\r\nAUTH\r\n$6\r\ns3cret\r\n'), 'AUTH •••'],
  ['Redis', 0, 6379, B('-WRONGPASS invalid password\r\n'), 'Error WRONGPASS invalid password', 0, true],
  ['Redis', 0, 6379, B('$5\r\nhello\r\n'), 'Reply hello'],
  ['MongoDB', 1, 27017, msg(0, doc(bs('find', 'orders'), bd('filter', doc(bi('qty', 5))), bs('$db', 'shop'))), 'find orders · db shop · {qty: 5}'],
  ['MongoDB', 0, 27017, msg(7, doc(bf('ok', 0), bs('errmsg', 'not authorized'), bi('code', 13))), 'Error not authorized', 0, true],
  ['SSH', 0, 2222, B('SSH-2.0-OpenSSH_9.6\r\n'), 'Version SSH-2.0-OpenSSH_9.6'],
  ['SSH', 1, 22, ssh(20, Buffer.alloc(16, 1), names('curve25519-sha256'), names('ssh-ed25519'), names('aes128-ctr'), names('aes128-ctr'), names('hmac-sha2-256'), names('hmac-sha2-256'), names('none'), names('none'), names(''), names(''), 0, n32(0)), 'Key exchange start'],
  ['SSH', 1, 22, Buffer.alloc(52, 0x9d), 'Encrypted (52 bytes)'],
  ['SMTP', 1, 25, B('MAIL FROM:<ann@example.com>\r\n'), 'MAIL FROM:<ann@example.com>'],
  ['SMTP', 1, 587, B('AUTH PLAIN AGFubgBzM2NyZXQ=\r\n'), 'AUTH PLAIN •••'],
  ['SMTP', 0, 25, B('550 No such user\r\n'), '550 No such user', 0, true],
  ['FTP', 1, 21, B('PASS s3cret\r\n'), 'PASS •••'],
  ['FTP', 0, 21, B('230 Logged in\r\n'), '230 Logged in'],
  ['LDAP', 1, 389, ld(1, tlv(0x60, i(3), oct('cn=ann,dc=ex'), tlv(0x80, 's3cret'))), 'Bind cn=ann,dc=ex'],
  ['LDAP', 0, 389, ld(1, tlv(0x61, en(49), oct(''), oct('bad'))), 'Bind result invalid credentials', 0, true],
  ['LDAP', 1, 389, ld(2, tlv(0x63, oct('dc=ex'), en(2), en(0), i(0), i(0), tlv(1, 0), tlv(0xa0, tlv(0xa3, oct('uid'), oct('ann')), tlv(0xa2, tlv(0x87, 'mail')), tlv(0xa4, oct('cn'), seq(tlv(0x80, 'a'), tlv(0x82, 'n')))), seq(oct('cn')))), 'Search dc=ex · subtree · (&(uid=ann)(!(mail=*))(cn=a*n))'],
  ['LDAP', 0, 389, B(ld(2, tlv(0x64, oct('uid=ann,dc=ex'), seq(seq(oct('cn'), tlv(0x31, oct('Ann')))))), ld(2, tlv(0x65, en(0), oct(''), oct('')))), 'Entry uid=ann,dc=ex | Search done success'],
  ['Kerberos', 1, 88, krb(tlv(0x6a, seq(ctx(1, i(5)), ctx(2, i(10)), ctx(4, seq(ctx(0, tlv(3, 0, n32(0))), ctx(1, princ('ann')), ctx(2, gs('EX.COM')), ctx(3, princ('krbtgt', 'EX.COM')), ctx(5, time('20300101000000Z')), ctx(7, i(5)), ctx(8, seq(i(18)))))))), 'AS request ann → krbtgt/EX.COM · EX.COM'],
  ['Kerberos', 0, 88, tlv(0x7e, seq(ctx(0, i(5)), ctx(1, i(30)), ctx(4, time('20300101000000Z')), ctx(5, i(1)), ctx(6, i(24)), ctx(9, gs('EX.COM')), ctx(10, princ('krbtgt', 'EX.COM')))), 'Error wrong password krbtgt/EX.COM · EX.COM', 1, true],
  ['SMB', 1, 445, smb(3, 0, 0, B(l16(9), l16(0), l16(72), l16(share.length), share)), 'Connect share \\\\files\\hr'],
  ['SMB', 1, 445, smb(5, 0, 0, B(l16(57), Buffer.alloc(42), l16(120), l16(file.length), l32(0), l32(0), file)), 'Open pay\\2026.xlsx'],
  ['SMB', 0, 445, smb(5, 1, 0xc0000022, B(l16(9), l16(0), l32(0), 0)), 'Open reply access denied', 0, true],
  ['RDP', 1, 3389, B([3, 0, 0, 41, 36, 0xe0, 0, 0, 0, 0, 0], 'Cookie: mstshash=ann\r\n', [1, 0, 8, 0], l32(3)), 'Connect ann · TLS, NLA'],
  ['RDP', 0, 3389, B([3, 0, 0, 19, 14, 0xd0, 0, 0, 0x12, 0x34, 0, 2, 0, 8, 0], l32(2)), 'Connect reply · NLA'],
  ['SNMP', 1, 161, pdu(0xa0, 0, tlv(5)), 'Get 1.3.6.1.2.1.1.5.0', 1],
  ['SNMP', 0, 161, pdu(0xa2, 0, oct('core-sw1')), 'Response 1.3.6.1.2.1.1.5.0=core-sw1', 1],
  ['Syslog', 1, 514, B('<11>app: disk full'), 'user.error app: disk full', 1, true],
  ['DHCP', 0, 67, dhcp(2, [10, 0, 0, 50], [53, 1, 5, 51, 4, 0, 0, 14, 16, 54, 4, 10, 0, 0, 1]), 'ACK 10.0.0.50 · 02:00:00:00:00:09', 1],
];
const run = ([, client, port, d, , udp]) => sniffer.decode(client ? packet(udp, 50000, port, d) : packet(udp, port, 50000, d), 1);

test('server protocols: what the list shows, and what counts as an error', () => {
  for (const c of CASES) {
    const r = run(c);
    assert.deepStrictEqual([r.proto, r.info, r.bad], [c[0], c[4], !!c[6]]);
  }
});
test('server protocols: passwords are not shown', () => {
  for (const c of CASES) assert.doesNotMatch(JSON.stringify(run(c).layers) + run(c).info, /s3cret|AGFubgBzM2NyZXQ/);
});
test('server protocols: cut, damaged and unrelated data never throw, hang or pass for a message', () => {
  let x = 7; const rnd = () => (x = (x * 1103515245 + 12345) & 0x7fffffff) >> 8;
  for (const c of CASES) {
    for (let n = 0; n <= c[3].length; n++) run([...c.slice(0, 3), c[3].subarray(0, n), 0, c[5]]);
    for (let k = 0; k < 200; k++) { const d = Buffer.from(c[3]); d[rnd() % d.length] = rnd(); d[rnd() % d.length] = rnd(); const r = run([...c.slice(0, 3), d, 0, c[5]]); assert.ok(!/incomplete/.test(r.info)); }
  }
  for (const port of [5432, 3306, 6379, 27017, 25, 21, 389, 88, 445, 3389, 514]) for (const client of [0, 1]) for (const d of [Buffer.from('the middle of a long text, not a new message. '.repeat(20)), Buffer.alloc(600, 0xa7), Buffer.alloc(600)]) {
    assert.strictEqual(run(['', client, port, d]).proto, 'TCP', `${port} ${client} ${d.toString('latin1', 0, 5)}`);
  }
});
