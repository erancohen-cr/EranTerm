// Sniffer (feature 'sniffer'): the remote tcpdump command, a pcap stream reader and a small packet decoder.
// Pure functions, no I/O (main.js runs the capture). ponytail: only common protocols are decoded; Wireshark does the rest.

const { shq } = require('./util');
const { readApp } = require('./protocols');

const LIMITS = { packets: 50000, bytes: 100 * 1024 * 1024, ms: 10 * 60e3 };

// ---------- remote commands ----------
const TOOL_PATH = 'PATH="$PATH:/usr/sbin:/sbin:/usr/local/sbin"';
// Interfaces (the most useful one first), whether tcpdump is there, and the package manager that could install it.
// macOS / BSD: no "any" (Apple's writes a different file format), so the default route's interface comes first.
const IFACES_CMD = `${TOOL_PATH}
if [ -d /sys/class/net ]; then echo "IF any"; for i in /sys/class/net/*/; do i=\${i%/}; echo "IF \${i##*/}"; done
else route -n get default 2>/dev/null | sed -n 's/.*interface: */IF /p'; for i in $(ifconfig -l); do echo "IF $i"; done; fi
command -v tcpdump >/dev/null 2>&1 && echo "TCPDUMP"
for m in apt-get dnf yum zypper apk pacman; do command -v $m >/dev/null 2>&1 && { echo "PM $m"; break; }; done
echo "SSH $SSH_CONNECTION"`; // run through sh -c: the login shell may be fish or csh
const INSTALL = { 'apt-get': 'apt-get install tcpdump', dnf: 'dnf install tcpdump', yum: 'yum install tcpdump', zypper: 'zypper install tcpdump', apk: 'apk add tcpdump', pacman: 'pacman -S tcpdump' };
const IFACE_RE = /^[A-Za-z0-9_][\w.:@-]{0,31}$/;

function parseIfaces(out) {
  const get = k => out.split('\n').filter(l => l.startsWith(k + ' ')).map(l => l.slice(k.length + 1).trim()).filter(Boolean);
  return { ifaces: [...new Set(get('IF'))].filter(i => IFACE_RE.test(i)), tcpdump: /^TCPDUMP$/m.test(out), install: INSTALL[get('PM')[0]] || '', ssh: get('SSH')[0] || '' };
}

// The user's filter without EranTerm's own SSH connection: capturing that one would capture the capture, for ever.
// ssh: the server's $SSH_CONNECTION ("client port server port"). Unknown: every packet of the SSH port is left out.
function buildFilter(user, ssh, sshPort = 22) {
  const f = String(user || '').trim();
  if (f.length > 1000 || /[\0\r\n]/.test(f)) throw new Error('The filter must be one line of up to 1000 characters.');
  const [host = '', cport, , sport] = String(ssh || '').split(/\s+/);
  const ip = host.replace(/%.*$/, ''), num = p => /^\d{1,5}$/.test(p || '');
  const own = /^[0-9a-fA-F:.]+$/.test(ip) && num(cport) && num(sport)
    ? `not (host ${ip} and tcp port ${cport} and tcp port ${sport})` : `not tcp port ${Number(sshPort) || 22}`;
  return f ? `(${f}) and ${own}` : own;
}

// Writes a pcap to stdout until stdin closes (Stop, tab closed, connection lost), so no tcpdump is ever left behind:
// it may run as root, where closing the channel alone would not end it on a quiet interface.
function captureCmd({ iface, filter }) {
  if (!IFACE_RE.test(iface || '')) throw new Error(`Unexpected interface name: ${iface}`);
  return `${TOOL_PATH}
command -v tcpdump >/dev/null 2>&1 || { echo "tcpdump: not found" >&2; exit 127; }
exec 3<&0
tcpdump -i ${shq(iface)} -n -U -s 0 -c ${LIMITS.packets} -w - ${shq(filter)} </dev/null 3<&- &
p=$!
{ cat <&3; kill $p; } >/dev/null 2>&1 &
w=$!
exec 3<&-
wait $p; code=$?
kill $w 2>/dev/null
exit $code`;
}

// tcpdump / sudo stderr -> one message ('' = nothing wrong) and the packets the server's kernel dropped.
function parseStderr(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const dropped = Number(text.match(/(\d+) packets? dropped by kernel/)?.[1] || 0);
  const err = lines.filter(l => !/listening on|verbose output|packets? (captured|received|dropped)|data link type|^Warning: |^\[sudo\]/i.test(l))
    .map(l => l.replace(/^tcpdump: /, '')).join(' ');
  return { dropped, error: err };
}

// ---------- pcap stream ----------
class PcapReader {
  constructor() { this.rest = Buffer.alloc(0); this.off = 0; this.head = null; }
  // -> [{ off (of its data in the file), ts (seconds), cap, len, data }]
  push(chunk) {
    let b = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk, at = 0;
    const out = [];
    if (!this.head) {
      if (b.length < 24) { this.rest = b; return out; }
      const m = b.readUInt32LE(0), sw = b.readUInt32BE(0);
      const le = m === 0xa1b2c3d4 || m === 0xa1b23c4d, magic = le ? m : sw;
      if (magic !== 0xa1b2c3d4 && magic !== 0xa1b23c4d) throw new Error('The server sent something other than a packet capture.');
      this.head = { le, frac: magic === 0xa1b23c4d ? 1e9 : 1e6, link: (le ? b.readUInt32LE(20) : b.readUInt32BE(20)) & 0xffff };
      at = 24;
    }
    const u32 = o => (this.head.le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    while (b.length - at >= 16) {
      const cap = u32(at + 8);
      if (cap > 0x100000) throw new Error('The packet capture is damaged.');
      if (b.length - at < 16 + cap) break;
      out.push({ off: this.off + at + 16, ts: u32(at) + u32(at + 4) / this.head.frac, cap, len: u32(at + 12), data: b.subarray(at + 16, at + 16 + cap) });
      at += 16 + cap;
    }
    this.rest = Buffer.from(b.subarray(at)); // a copy: must not keep the whole chunk alive
    this.off += at;
    return out;
  }
}

// ---------- decoder ----------
const hex = (n, w = 4) => '0x' + n.toString(16).padStart(w, '0');
const mac = (b, o) => [...bytes(b, o, 6)].map(x => x.toString(16).padStart(2, '0')).join(':');
const ip4 = (b, o) => [...bytes(b, o, 4)].join('.');
function bytes(b, o, n) { if (o + n > b.length) throw new RangeError('truncated'); return b.subarray(o, o + n); }
function ip6(b, o) {
  bytes(b, o, 16);
  const g = Array.from({ length: 8 }, (_, i) => b.readUInt16BE(o + i * 2).toString(16));
  let best = [0, 0]; // the longest run of zero groups becomes "::"
  for (let i = 0; i < 8; i++) { let n = 0; while (g[i + n] === '0') n++; if (n > best[1]) best = [i, n]; }
  return best[1] < 2 ? g.join(':') : `${g.slice(0, best[0]).join(':')}::${g.slice(best[0] + best[1]).join(':')}`;
}
const printable = s => s.replace(/[^\x20-\x7e]/g, '.');

const ICMP4 = { 0: 'Echo reply', 3: 'Destination unreachable', 5: 'Redirect', 8: 'Echo request', 11: 'Time exceeded' };
const ICMP6 = { 1: 'Destination unreachable', 2: 'Packet too big', 3: 'Time exceeded', 128: 'Echo request', 129: 'Echo reply', 133: 'Router solicitation', 134: 'Router advertisement', 135: 'Neighbor solicitation', 136: 'Neighbor advertisement' };
const IP_PROTO = { 2: 'IGMP', 47: 'GRE', 50: 'ESP', 51: 'AH', 89: 'OSPF', 112: 'VRRP', 132: 'SCTP' };
const DNS_TYPE = { 1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 64: 'SVCB', 65: 'HTTPS', 255: 'ANY' };
const RCODE = { 1: 'format error', 2: 'server failure', 3: 'no such name', 4: 'not implemented', 5: 'refused' };

function dnsName(b, o) {
  const labels = [];
  let end = -1;
  for (let hops = 0; hops < 128; hops++) { // a name that points at itself must not loop
    const n = b.readUInt8(o);
    if ((n & 0xc0) === 0xc0) { if (end < 0) end = o + 2; o = b.readUInt16BE(o) & 0x3fff; continue; }
    if (!n) return { name: labels.join('.') || '.', end: end < 0 ? o + 1 : end };
    labels.push(printable(bytes(b, o + 1, n).toString('latin1')));
    o += n + 1;
  }
  throw new RangeError('bad name');
}
function dns(b, r, label) {
  const flags = b.readUInt16BE(2), reply = !!(flags & 0x8000), qd = b.readUInt16BE(4), an = b.readUInt16BE(6);
  const f = [['ID', hex(b.readUInt16BE(0))], ['Kind', reply ? 'response' : 'query']];
  r.proto = label;
  r.info = reply ? 'Response' : 'Query';
  r.layers.push([label, f]);
  let o = 12;
  for (let i = 0; i < qd; i++) {
    const q = dnsName(b, o), type = b.readUInt16BE(q.end), t = DNS_TYPE[type] || `type ${type}`;
    f.push(['Question', `${q.name} ${t}`]);
    if (!i) r.info += ` ${t} ${q.name}`;
    o = q.end + 4;
  }
  if (flags & 15) { r.info += ` (${RCODE[flags & 15] || 'error ' + (flags & 15)})`; f.push(['Error', RCODE[flags & 15] || String(flags & 15)]); }
  const answers = [];
  for (let i = 0; i < an; i++) {
    const n = dnsName(b, o), type = b.readUInt16BE(n.end), len = b.readUInt16BE(n.end + 8), d = n.end + 10;
    const v = type === 1 ? ip4(b, d) : type === 28 ? ip6(b, d) : [2, 5, 12].includes(type) ? dnsName(b, d).name : `${len} bytes`;
    answers.push(v);
    f.push(['Answer', `${n.name} ${DNS_TYPE[type] || type} ${v}`]);
    if (i === 0) r.info += ' →';
    if (i < 3) r.info += (i ? ', ' : ' ') + v;
    o = d + len;
  }
  if (answers.length > 3) r.info += ` +${answers.length - 3}`;
}

const TLS_HS = { 1: 'Client Hello', 2: 'Server Hello', 11: 'Certificate' };
const TLS_REC = { 20: 'Change cipher spec', 21: 'Alert', 22: 'Handshake', 23: 'Application data' };
function sni(b) { // b: a TLS record holding a Client Hello
  let o = 5 + 4 + 2 + 32;
  o += 1 + b.readUInt8(o); // session id
  o += 2 + b.readUInt16BE(o); // ciphers
  o += 1 + b.readUInt8(o); // compression
  const end = o + 2 + b.readUInt16BE(o);
  for (o += 2; o + 4 <= end;) {
    const type = b.readUInt16BE(o), len = b.readUInt16BE(o + 2);
    if (type === 0) return printable(bytes(b, o + 9, b.readUInt16BE(o + 7)).toString('latin1'));
    o += 4 + len;
  }
  return '';
}
// ---------- MQTT (3.1, 3.1.1 and 5) ----------
const MQTT = ['', 'CONNECT', 'CONNACK', 'PUBLISH', 'PUBACK', 'PUBREC', 'PUBREL', 'PUBCOMP', 'SUBSCRIBE', 'SUBACK', 'UNSUBSCRIBE', 'UNSUBACK', 'PINGREQ', 'PINGRESP', 'DISCONNECT', 'AUTH'];
const CONNACK = { 0: 'accepted', 1: 'refused: protocol version', 2: 'refused: client ID', 3: 'refused: server unavailable', 4: 'refused: bad user name or password', 5: 'refused: not authorized',
  0x84: 'refused: protocol version', 0x85: 'refused: client ID', 0x86: 'refused: bad user name or password', 0x87: 'refused: not authorized', 0x88: 'refused: server unavailable' };
const CTRL = /[\0-\x1f\x7f-\x9f\ufffd]/g;
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
function varint(b, o) { // -> [value, next offset]
  let v = 0;
  for (let i = 0; i < 4; i++) { const x = b.readUInt8(o + i); v += (x & 127) * 128 ** i; if (x < 128) return [v, o + i + 1]; }
  throw new RangeError('bad length');
}
const mqttStr = (b, o) => { const n = b.readUInt16BE(o); return [bytes(b, o + 2, n).toString('utf8'), o + 2 + n]; };
// Payload as text, or its size when it is binary.
function mqttText(p) {
  const s = p.toString('utf8'), odd = (s.replace(/[\t\r\n]/g, '').match(CTRL) || []).length;
  return odd > s.length / 10 ? `${p.length} bytes of binary data` : s.replace(CTRL, ' ');
}
// Topic filters of (UN)SUBSCRIBE; null if they don't fill the message exactly (then it is read as MQTT 5, with properties first).
function mqttTopics(b, o, qos) {
  const out = [];
  try { while (o < b.length) { const [t, e] = mqttStr(b, o); out.push(t); o = e + qos; } } catch { return null; }
  return o === b.length && out.length && out.every(t => t && !t.match(CTRL)) ? out : null;
}
// The message at `o` -> { info, fields, end, bad }, or null when this is not the start of an MQTT message.
function mqttMsg(b, o) {
  const type = b.readUInt8(o) >> 4, fl = b[o] & 15, name = MQTT[type];
  if (!name || (type !== 3 && fl !== (type === 6 || type === 8 || type === 10 ? 2 : 0))) return null;
  const [len, at] = varint(b, o + 1), end = at + len, m = b.subarray(at, end), f = [], r = { info: name, fields: f, end, bad: false };
  if (type === 3) {
    const qos = (fl >> 1) & 3, n = m.readUInt16BE(0);
    if (qos === 3 || !n || n + 2 > len) return null;
    const [topic, e] = mqttStr(m, 0);
    if (topic.match(CTRL)) return null; // the middle of a long message, not a new one
    let p = m.subarray(e + (qos ? 2 : 0));
    if (p[0] === 0) p = p.subarray(1); // ponytail: MQTT 5's empty property list. Non-empty ones show as part of the payload: the version is only known from CONNECT
    const text = mqttText(p), cut = end > b.length;
    r.info += ` ${topic}${p.length ? ' · ' + clip(text.replace(/\s+/g, ' '), 200) : ''}${cut ? ' (continues in the next packet)' : ''}`;
    f.push(['Topic', topic], ['QoS', qos], ['Retain', fl & 1 ? 'yes' : 'no'], ...(fl & 8 ? [['Duplicate', 'yes']] : []), ...(qos ? [['Message ID', m.readUInt16BE(e)]] : []), ['Payload', clip(text, 4000) || 'empty']);
  } else if (type === 1) {
    const [proto, e] = mqttStr(m, 0);
    if (proto !== 'MQTT' && proto !== 'MQIsdp') return null;
    const level = m.readUInt8(e), cf = m.readUInt8(e + 1);
    const props = (x, on = level >= 5) => { if (!on) return x; const [n, y] = varint(m, x); return y + n; };
    let [id, x] = mqttStr(m, props(e + 4));
    f.push(['Version', { 3: '3.1', 4: '3.1.1', 5: '5' }[level] || level], ['Client ID', id || '(none)'], ['Keep alive', `${m.readUInt16BE(e + 2)} s`], ['Clean session', cf & 2 ? 'yes' : 'no']);
    r.info += id ? ` ${id.replace(CTRL, ' ')}` : '';
    if (cf & 4) { let t; [t, x] = mqttStr(m, props(x)); x += 2 + m.readUInt16BE(x); f.push(['Will topic', t]); }
    if (cf & 128) { let u; [u, x] = mqttStr(m, x); f.push(['User name', u]); r.info += ` · user ${u.replace(CTRL, ' ')}`; }
    if (cf & 64) f.push(['Password', 'sent (readable in the bytes)']);
  } else if (type === 2) {
    const code = m.readUInt8(1), what = CONNACK[code] || (code >= 128 ? `refused: code ${code}` : `code ${code}`);
    r.info += ` ${what}`; r.bad = code !== 0;
    f.push(['Result', what], ['Session present', m[0] & 1 ? 'yes' : 'no']);
  } else if (type === 8 || type === 10) {
    const q = type === 8 ? 1 : 0;
    let topics = mqttTopics(m, 2, q);
    if (!topics) { const [n, x] = varint(m, 2); topics = mqttTopics(m, x + n, q); }
    if (!topics) return null;
    r.info += ' ' + clip(topics.join(', '), 200);
    f.push(['Message ID', m.readUInt16BE(0)], ...topics.map(t => ['Topic filter', t]));
  } else if (type < 12) { r.info += ` id=${m.readUInt16BE(0)}`; f.push(['Message ID', m.readUInt16BE(0)]); }
  else if (type < 14 && len) return null;
  return r;
}
function show(r, proto, msgs) { // the messages of one packet: the first three in the list, up to 50 in the details
  r.proto = proto;
  r.info = msgs.slice(0, 3).map(m => m.info).join(' | ') + (msgs.length > 3 ? ` | +${msgs.length - 3} more` : '');
  r.bad ||= msgs.some(m => m.bad);
  for (const m of msgs.slice(0, 50)) r.layers.push([`${proto} ${m.info.split(' ')[0]}`, m.fields]);
}
function mqtt(b, r) { // one packet often carries several messages
  const msgs = [];
  for (let o = 0; o < b.length;) {
    let m = null;
    try { m = mqttMsg(b, o); } catch { /* cut off, or not MQTT */ }
    if (!m) break;
    msgs.push(m);
    o = m.end;
  }
  if (!msgs.length) return false;
  show(r, 'MQTT', msgs);
  return true;
}

function tcpPayload(b, r, sp, dp) {
  const port1883 = sp === 1883 || dp === 1883;
  if ((port1883 || (b[0] === 0x10 && /MQTT|MQIsdp/.test(b.toString('latin1', 0, 14)))) && mqtt(b, r)) return; // a CONNECT is recognized on any port
  if (b.length >= 6 && TLS_REC[b[0]] && b[1] === 3 && b[2] && b[2] <= 4) {
    const hello = b[0] === 22 && TLS_HS[b[5]];
    const f = [['Record', TLS_REC[b[0]]]];
    r.proto = 'TLS';
    r.info = hello || TLS_REC[b[0]];
    r.layers.push(['TLS', f]);
    if (hello) f.push(['Message', hello]);
    if (b[0] === 22 && b[5] === 1) {
      let name = '';
      try { name = sni(b); } catch { /* the hello spans several packets */ }
      if (name) { r.info += ` · ${name}`; f.push(['Server name', name]); }
    }
    return;
  }
  const app = readApp(b, sp, dp);
  if (app) return show(r, app.proto, app.msgs);
  const head = b.subarray(0, 4096).toString('latin1');
  if (!/^(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE) \S+ HTTP\/1|HTTP\/1\.\d \d{3})/.test(head)) return;
  const lines = head.split('\r\n\r\n')[0].split('\r\n').map(printable);
  const host = lines.find(l => /^host:/i.test(l))?.slice(5).trim();
  r.proto = 'HTTP';
  r.info = lines[0].slice(0, 300) + (host ? ` · ${host}` : '');
  r.layers.push(['HTTP', lines.map((l, i) => { const m = i ? l.match(/^([^:]+):\s*(.*)$/) : null; return m ? [m[1], m[2]] : ['', l]; })]);
}

function tcp(b, r) {
  const sp = b.readUInt16BE(0), dp = b.readUInt16BE(2);
  Object.assign(r, { proto: 'TCP', src: join(r.src, sp), dst: join(r.dst, dp) });
  const fl = b.readUInt8(13), flags = ['FIN', 'SYN', 'RST', 'PSH', 'ACK', 'URG'].filter((_, i) => fl & (1 << i)).join(', ');
  const seq = b.readUInt32BE(4), ack = b.readUInt32BE(8), win = b.readUInt16BE(14), hl = (b[12] >> 4) * 4;
  const len = Math.max(0, b.length - hl);
  r.info = `[${flags}] Seq=${seq}${fl & 16 ? ` Ack=${ack}` : ''} Win=${win} Len=${len}`;
  r.layers.push(['TCP', [['Source port', sp], ['Destination port', dp], ['Flags', flags || 'none'], ['Sequence', seq], ['Acknowledgment', ack], ['Window', win], ['Header length', hl], ['Data', `${len} bytes`]]]);
  r.tcp = { seq, syn: !!(fl & 2), data: b.subarray(hl) }; // for followStream
  if (fl & 4) r.bad = true;
  if (len) tcpPayload(b.subarray(hl), r, sp, dp);
}
function udp(b, r) {
  const sp = b.readUInt16BE(0), dp = b.readUInt16BE(2), len = b.readUInt16BE(4);
  Object.assign(r, { proto: 'UDP', src: join(r.src, sp), dst: join(r.dst, dp), info: `Len=${Math.max(0, len - 8)}` });
  r.layers.push(['UDP', [['Source port', sp], ['Destination port', dp], ['Data', `${Math.max(0, len - 8)} bytes`]]]);
  const has = p => sp === p || dp === p, d = b.subarray(8);
  if (has(53)) dns(d, r, 'DNS');
  else if (has(5353)) dns(d, r, 'mDNS');
  else if (has(123)) { r.proto = 'NTP'; r.info = 'Time sync'; }
  else if (has(443)) { r.proto = 'QUIC'; }
  else { const app = readApp(d, sp, dp, true); if (app) show(r, app.proto, app.msgs); }
}
const join = (ip, port) => (ip.includes(':') ? `[${ip}]:${port}` : `${ip}:${port}`);

function transport(proto, b, r) {
  if (proto === 6) return tcp(b, r);
  if (proto === 17) return udp(b, r);
  if (proto === 1 || proto === 58) {
    const t = b.readUInt8(0), code = b.readUInt8(1), name = (proto === 1 ? ICMP4 : ICMP6)[t] || `Type ${t}`;
    const echo = /^Echo/.test(name), f = [['Type', `${name} (${t})`], ['Code', code]];
    r.proto = proto === 1 ? 'ICMP' : 'ICMPv6';
    r.info = name + (echo ? ` id=${b.readUInt16BE(4)} seq=${b.readUInt16BE(6)}` : code ? ` (code ${code})` : '');
    r.bad = name === 'Destination unreachable' || name === 'Time exceeded';
    r.layers.push([r.proto, f]);
    return;
  }
  r.proto = IP_PROTO[proto] || 'IP';
  r.info = IP_PROTO[proto] ? '' : `IP protocol ${proto}`;
}
function ipv4(b, r) {
  const hl = (b.readUInt8(0) & 15) * 4, total = b.readUInt16BE(2), frag = b.readUInt16BE(6), proto = b.readUInt8(9);
  Object.assign(r, { proto: 'IPv4', src: ip4(b, 12), dst: ip4(b, 16) });
  r.layers.push(['IPv4', [['Source', r.src], ['Destination', r.dst], ['TTL', b[8]], ['Protocol', proto], ['Length', total], ['Identification', hex(b.readUInt16BE(4))]]]);
  if (frag & 0x1fff) { r.info = `Fragment, offset ${(frag & 0x1fff) * 8}`; return; }
  transport(proto, b.subarray(hl, total > hl ? total : undefined), r); // total 0: segmentation offload. The cut drops Ethernet padding
}
function ipv6(b, r) {
  const plen = b.readUInt16BE(4);
  let next = b.readUInt8(6), o = 40;
  Object.assign(r, { proto: 'IPv6', src: ip6(b, 8), dst: ip6(b, 24) });
  r.layers.push(['IPv6', [['Source', r.src], ['Destination', r.dst], ['Hop limit', b[7]], ['Next header', next], ['Length', plen]]]);
  while (next === 0 || next === 43 || next === 60 || next === 44) { // extension headers
    if (next === 44 && b.readUInt16BE(o + 2) & 0xfff8) { r.info = `Fragment, offset ${b.readUInt16BE(o + 2) & 0xfff8}`; return; }
    const len = next === 44 ? 8 : (b.readUInt8(o + 1) + 1) * 8;
    next = b.readUInt8(o);
    o += len;
  }
  transport(next, b.subarray(o, plen ? 40 + plen : undefined), r);
}
function arp(b, r) {
  const op = b.readUInt16BE(6), from = ip4(b, 14), to = ip4(b, 24);
  Object.assign(r, { proto: 'ARP', src: from, dst: to, info: op === 1 ? `Who has ${to}? Tell ${from}` : `${from} is at ${mac(b, 8)}` });
  r.layers.push(['ARP', [['Operation', op === 1 ? 'request' : op === 2 ? 'reply' : op], ['Sender', `${from} (${mac(b, 8)})`], ['Target', `${to} (${mac(b, 18)})`]]]);
}
function network(type, b, r) {
  if (type === 0x8100 || type === 0x88a8) { // VLAN tag
    r.layers.push(['VLAN', [['ID', b.readUInt16BE(0) & 0xfff]]]);
    return network(b.readUInt16BE(2), b.subarray(4), r);
  }
  if (type === 0x0800) return ipv4(b, r);
  if (type === 0x86dd) return ipv6(b, r);
  if (type === 0x0806) return arp(b, r);
  r.proto = type < 0x600 ? 'LLC' : type === 0x88cc ? 'LLDP' : hex(type);
}
const byVersion = (b, r) => (b.readUInt8(0) >> 4 === 6 ? ipv6 : ipv4)(b, r);
const LINK = {
  1: (b, r) => { // Ethernet
    Object.assign(r, { src: mac(b, 6), dst: mac(b, 0) });
    r.layers.push(['Ethernet', [['Source', r.src], ['Destination', r.dst], ['Type', hex(b.readUInt16BE(12))]]]);
    network(b.readUInt16BE(12), b.subarray(14), r);
  },
  0: (b, r) => byVersion(b.subarray(4), r), // BSD loopback
  108: (b, r) => byVersion(b.subarray(4), r),
  12: byVersion, 14: byVersion, 101: byVersion, // raw IP (VPN tunnels)
  113: (b, r) => { r.layers.push(['Linux capture', [['Type', hex(b.readUInt16BE(14))]]]); network(b.readUInt16BE(14), b.subarray(16), r); }, // "any"
  276: (b, r) => { r.layers.push(['Linux capture', [['Type', hex(b.readUInt16BE(0))], ['Interface number', b.readUInt32BE(4)]]]); network(b.readUInt16BE(0), b.subarray(20), r); }, // "any", newer
};
// One packet -> { src, dst, proto, info, bad, layers: [[name, [[field, value], …]], …] }. Never throws: what was read so far is kept.
function decode(b, link) {
  const r = { src: '', dst: '', proto: '?', info: '', bad: false, layers: [] };
  if (!LINK[link]) { r.info = `Link type ${link} is not decoded here`; return r; }
  try { LINK[link](b, r); } catch { r.info = (r.info + ' [incomplete packet]').trim(); }
  return r;
}

function hexDump(b) {
  const out = [];
  for (let o = 0; o < b.length; o += 16) {
    const row = b.subarray(o, o + 16), h = [...row].map(x => x.toString(16).padStart(2, '0'));
    out.push(`${o.toString(16).padStart(4, '0')}  ${h.slice(0, 8).join(' ').padEnd(23)}  ${h.slice(8).join(' ').padEnd(23)}  ${printable(row.toString('latin1'))}`);
  }
  return out.join('\n');
}

// Follow TCP stream: the data of one connection in the order the programs saw it. Repeated packets count once, late ones are
// put in place, and what the capture missed is reported.
class StreamBuilder {
  constructor(src, dst, max = 1024 * 1024) { this.a = src; this.b = dst; this.max = max; this.size = 0; this.out = []; this.side = { true: { next: null, held: [] }, false: { next: null, held: [] } }; }
  add(r) { // r: decode()'s result
    if (!r.tcp || this.full) return;
    const fwd = r.src === this.a && r.dst === this.b;
    if (!fwd && !(r.src === this.b && r.dst === this.a)) return;
    const s = this.side[fwd];
    if (r.tcp.syn) { // a new connection on the same ports too
      const next = (r.tcp.seq + 1) >>> 0;
      if (s.next !== next) { this.flush(fwd); s.next = next; }
      return;
    }
    if (!r.tcp.data.length) return;
    s.next ??= r.tcp.seq;
    s.held.push({ seq: r.tcp.seq, data: Buffer.from(r.tcp.data) });
    this.drain(fwd);
    if (s.held.length > 200) this.skip(fwd); // the missing piece is not coming: it was not captured
  }
  drain(fwd) {
    const s = this.side[fwd];
    for (let again = true; again;) {
      again = false;
      s.held = s.held.filter(h => {
        const late = (s.next - h.seq) | 0; // signed: sequence numbers wrap around
        if (late < 0) return true;
        if (late < h.data.length) { this.put(fwd, h.data.subarray(late)); s.next = (h.seq + h.data.length) >>> 0; again = true; }
        return false;
      });
    }
  }
  skip(fwd) {
    const s = this.side[fwd], first = s.held.reduce((m, h) => (((h.seq - m.seq) | 0) < 0 ? h : m));
    this.out.push({ fwd, missing: (first.seq - s.next) >>> 0 });
    s.next = first.seq;
    this.drain(fwd);
  }
  flush(fwd) { while (this.side[fwd].held.length) this.skip(fwd); }
  put(fwd, data) {
    if (this.size + data.length > this.max) { data = data.subarray(0, this.max - this.size); this.full = true; }
    this.size += data.length;
    const last = this.out[this.out.length - 1];
    if (last?.parts && last.fwd === fwd) last.parts.push(data); else this.out.push({ fwd, parts: [data] });
  }
  // -> { full, bytes, chunks: [{ fwd, text } | { fwd, missing }] }
  result(asHex) {
    this.flush(true); this.flush(false);
    return { full: !!this.full, bytes: this.size, chunks: this.out.map(c => {
      if (!c.parts) return c;
      const b = Buffer.concat(c.parts);
      return { fwd: c.fwd, text: asHex ? hexDump(b) : b.toString('utf8').replace(/\r\n/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f-\x9f\ufffd]/g, '.') };
    }) };
  }
}

module.exports = { StreamBuilder, LIMITS, IFACES_CMD, parseIfaces, buildFilter, captureCmd, parseStderr, PcapReader, decode, hexDump };
