// Server protocols of the Sniffer, one packet at a time: databases, mail, FTP, sign-in, file sharing, remote desktop, SNMP, syslog, DHCP.
// ponytail: chosen by the usual port, and a message longer than one packet shows its first part only; what follows stays TCP.
// So each reader must refuse bytes that don't start a message (return, or throw). Passwords are never put in the summary or the fields.
const CTRL = /[\0-\x1f\x7f-\x9f\ufffd]/g;
const HIDDEN = 'sent (readable in the bytes)';
const clean = (s, n = 300) => { s = String(s).replace(/\s+/g, ' ').replace(CTRL, '.').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const need = ok => { if (!ok) throw new RangeError('not a message'); };
const cut = (b, o, n) => { need(n >= 0 && o + n <= b.length); return b.subarray(o, o + n); };
const zstr = (b, o) => { const e = b.indexOf(0, o); need(e >= 0); return [b.toString('utf8', o, e), e + 1]; };
const utf16 = b => b.toString('utf16le');
const ip4 = b => [...cut(b, 0, 4)].join('.');

// ---------- databases ----------
const PG_AUTH = { 0: 'accepted', 3: 'asks for a password', 5: 'asks for a password (MD5)', 7: 'GSSAPI', 9: 'SSPI', 10: 'asks for a password (SCRAM)', 11: 'SCRAM continues', 12: 'SCRAM done' };
const PG_C = { Q: 'Query', P: 'Parse', B: 'Bind', E: 'Execute', D: 'Describe', S: 'Sync', X: 'Terminate', p: 'Password', C: 'Close', H: 'Flush', d: 'Copy data', c: 'Copy done', f: 'Copy failed', F: 'Function call' };
const PG_S = { R: 'Authentication', S: 'Parameter', K: 'Cancel key', Z: 'Ready', T: 'Columns', D: 'Row', C: 'Done', E: 'Error', N: 'Notice', 1: 'Parse done', 2: 'Bind done', 3: 'Close done', n: 'No data', t: 'Parameter types', s: 'Suspended', I: 'Empty query', G: 'Copy in', H: 'Copy out', W: 'Copy both', d: 'Copy data', c: 'Copy done', A: 'Notification', V: 'Function result', v: 'Protocol version' };
function postgres(b, client, add) {
  if (client && b.length >= 8 && b.readUInt32BE(0) === b.length) {
    const code = b.readUInt32BE(4), what = { 80877103: 'Asks for TLS', 80877104: 'Asks for GSSAPI encryption', 80877102: 'Cancel request' }[code];
    if (what) return void add(what);
    if (code >>> 16 === 3) {
      const m = add('Connect');
      for (let o = 8; b[o];) { let k, v; [k, o] = zstr(b, o); [v, o] = zstr(b, o); m.fields.push([clean(k), clean(v)]); if (k === 'user' || k === 'database') m.info += ` ${k}=${clean(v)}`; }
      return;
    }
  }
  if (!client && b.length === 1 && (b[0] === 0x53 || b[0] === 0x4e)) return void add(b[0] === 0x53 ? 'TLS accepted' : 'TLS refused');
  let rows = null;
  for (let o = 0; o + 5 <= b.length;) {
    const t = String.fromCharCode(b[o]), name = (client ? PG_C : PG_S)[t], len = b.readUInt32BE(o + 1), d = b.subarray(o + 5, o + 1 + len);
    if (!name || len < 4 || len > 0x3fffffff || (!o && len > 0x1000000)) return;
    o += 1 + len;
    if (!client && t === 'D') { if (rows) { rows.n++; rows.info = `${rows.n} rows`; rows.fields[0][1] = rows.n; } else { rows = add('1 row', [['Rows in this packet', 1]]); rows.n = 1; } continue; }
    const m = add(name);
    if (client && (t === 'Q' || t === 'P')) {
      const at = t === 'P' ? zstr(d, 0)[1] : 0, e = d.indexOf(0, at), sql = d.toString('utf8', at, e < 0 ? d.length : e);
      m.info += ` ${clean(sql)}`; m.fields.push(['SQL', clean(sql, 4000)]);
    } else if (client && t === 'p') m.fields.push(['Password', HIDDEN]);
    else if (t === 'R') { const c = d.readUInt32BE(0); m.info += ` ${PG_AUTH[c] || `method ${c}`}`; }
    else if (!client && t === 'S') { const [k, x] = zstr(d, 0); m.info += ` ${clean(k)}`; m.fields.push([clean(k), clean(zstr(d, x)[0])]); }
    else if (!client && t === 'C') { m.info += ` ${clean(zstr(d, 0)[0])}`; }
    else if (!client && t === 'T') {
      const n = d.readUInt16BE(0), cols = [];
      m.info += ` (${n})`;
      for (let i = 0, x = 2; i < n; i++) { let c; [c, x] = zstr(d, x); cols.push(clean(c)); x += 18; }
      m.info += ` ${clean(cols.join(', '))}`; m.fields.push(['Columns', cols.join(', ')]);
    } else if (!client && (t === 'E' || t === 'N')) {
      m.bad = t === 'E';
      for (let x = 0; d[x];) { const k = String.fromCharCode(d[x]); let v; [v, x] = zstr(d, x + 1); const f = { S: 'Severity', C: 'Code', M: 'Message', D: 'Detail', H: 'Hint' }[k]; if (f) m.fields.push([f, clean(v, 2000)]); if (k === 'M') m.info += ` ${clean(v)}`; }
    }
  }
}
const MY_CMD = { 1: 'Quit', 2: 'Use database', 3: 'Query', 4: 'Field list', 9: 'Statistics', 14: 'Ping', 17: 'Change user', 18: 'Binlog dump', 22: 'Prepare', 23: 'Execute', 24: 'Long data', 25: 'Close statement', 26: 'Reset statement', 27: 'Set option', 28: 'Fetch', 30: 'Binlog dump (GTID)', 31: 'Reset connection' };
function mysql(b, client, add) {
  const len = b.readUIntLE(0, 3), seq = b.readUInt8(3), d = b.subarray(4, 4 + len), c = d.readUInt8(0);
  if (client && !seq) {
    if (!MY_CMD[c] || b.length > len + 4) return;
    const m = add(MY_CMD[c]);
    if (c === 2 || c === 3 || c === 22) {
      const s = d.toString('utf8', c === 3 && d[1] === 0 && d[2] === 1 ? 3 : 1); // 0, 1: MySQL 8's empty query attributes
      m.info += ` ${clean(s)}`; m.fields.push([c === 2 ? 'Database' : 'SQL', clean(s, 4000)]);
    }
    if (c === 23 || c === 25) { const id = d.readUInt32LE(1); m.info += ` #${id}`; m.fields.push(['Statement', id]); }
  } else if (client && seq === 1 && len >= 32 && b.length === len + 4 && d.subarray(13, 32).every((x, i) => !x || i > 18)) {
    if (len === 32) return void add('Asks for TLS');
    const [user] = zstr(d, 32);
    add(`Login ${clean(user)}`, [['User name', clean(user)], ['Password', 'sent as a hash']]);
  } else if (!client && !seq && c === 10) {
    const [v] = zstr(d, 1);
    add(`Server greeting ${clean(v)}`, [['Version', clean(v)]]);
  } else if (!client && seq && c === 255 && len > 3) {
    const code = d.readUInt16LE(1), st = d[3] === 0x23, text = clean(d.toString('utf8', st ? 9 : 3), 2000);
    need(code >= 1000);
    add(`Error ${code} ${clean(text)}`, [['Code', code], ...(st ? [['SQL state', d.toString('latin1', 4, 9)]] : []), ['Message', text]], true);
  } else if (!client && seq && c === 0 && len >= 7 && b.length === len + 4) add('OK', d[1] < 251 ? [['Rows changed', d[1]]] : []);
  else if (!client && seq === 1 && len === 1 && c) add(`Result with ${c} column${c > 1 ? 's' : ''}`);
}
function redis(b, client, add) {
  const s = b.toString('latin1');
  if (client) {
    for (let o = 0; o < b.length;) {
      const h = /^\*(\d{1,7})\r\n/.exec(s.slice(o, o + 12));
      if (!h) return;
      const args = [];
      let x = o + h[0].length, whole = true;
      for (let i = 0; i < +h[1]; i++) {
        const l = /^\$(\d{1,9})\r\n/.exec(s.slice(x, x + 14));
        if (!l) { whole = false; break; }
        x += l[0].length;
        if (args.length < 100) args.push(b.toString('utf8', x, x + +l[1]));
        x += +l[1] + 2;
      }
      if (!args.length) return;
      const cmd = args[0].toUpperCase(), up = args.map(a => a.toUpperCase());
      const from = cmd === 'AUTH' ? 1 : cmd === 'HELLO' && up.includes('AUTH') ? up.indexOf('AUTH') + 1 : (cmd === 'CONFIG' && /PASS|AUTH/.test(up[2])) ? 3 : cmd === 'ACL' && up[1] === 'SETUSER' ? 3 : cmd === 'MIGRATE' ? 6 : Infinity;
      const show = args.map((a, i) => (i >= from ? '•••' : clean(a, 200)));
      add(clean([cmd, ...show.slice(1)].join(' ')), [['Command', cmd], ...show.slice(1).map((a, i) => [`Argument ${i + 1}`, a])]);
      if (!whole) return;
      o = x;
    }
    return;
  }
  const m = /^([+\-:$*%~#,_>(])([^\r\n]{0,2000})\r\n/.exec(s);
  if (!m) return;
  const [, t, v] = m;
  if ('$*%~>:'.includes(t) && !/^-?\d+$/.test(v)) return;
  if (t === '-') add(`Error ${clean(v)}`, [['Error', clean(v, 2000)]], true);
  else if (t === '$') add(v === '-1' ? 'Reply (nil)' : `Reply ${clean(b.toString('utf8', m[0].length, m[0].length + +v), 200)}`, [['Length', v]]);
  else if ('*%~>'.includes(t)) add(v === '-1' ? 'Reply (nil)' : `Reply with ${v} item${v === '1' ? '' : 's'}`);
  else if (t === '_') add('Reply (nil)');
  else add(`Reply ${clean(v)}`);
}
// The top fields of a BSON document go to `out` as they are read, so a cut document still shows its start.
function bson(b, o, out, depth = 0) {
  need(depth < 20);
  const end = o + b.readInt32LE(o);
  o += 4;
  while (o < end - 1) {
    const t = b.readUInt8(o); let k, v;
    [k, o] = zstr(b, o + 1);
    if (t === 1) { v = b.readDoubleLE(o); o += 8; }
    else if (t === 2 || t === 13 || t === 14) { const n = b.readInt32LE(o); v = cut(b, o + 4, n - 1).toString('utf8'); o += 4 + n; }
    else if (t === 3 || t === 4) { const sub = []; need(b.readInt32LE(o) >= 5); try { bson(b, o, sub, depth + 1); } finally { v = t === 4 ? `[${sub.map(x => x[1]).join(', ')}]` : `{${sub.map(x => x.join(': ')).join(', ')}}`; if (o + b.readInt32LE(o) > b.length) out.push([k, v + '…']); } o += b.readInt32LE(o); }
    else if (t === 5) { const n = b.readInt32LE(o); need(n >= 0); v = `(${n} bytes)`; o += 5 + n; }
    else if (t === 7) { v = cut(b, o, 12).toString('hex'); o += 12; }
    else if (t === 8) { v = !!b.readUInt8(o); o += 1; }
    else if (t === 9) { const n = Number(b.readBigInt64LE(o)), d = new Date(n); v = isNaN(d) ? n : d.toISOString(); o += 8; }
    else if (t === 6 || t === 10) v = null;
    else if (t === 11) { let p, q; [p, o] = zstr(b, o); [q, o] = zstr(b, o); v = `/${p}/${q}`; }
    else if (t === 16) { v = b.readInt32LE(o); o += 4; }
    else if (t === 17 || t === 18) { v = String(b.readBigInt64LE(o)); o += 8; }
    else if (t === 19) { v = '(decimal)'; o += 16; }
    else if (t === 255 || t === 127) v = t === 127 ? 'max' : 'min';
    else need(false);
    out.push([k, v]);
  }
}
function mongo(b, client, add) {
  const len = b.readInt32LE(0), op = b.readInt32LE(12);
  need(len >= 16 && len <= 48000000);
  if (op === 2012) return void add('Compressed message', [['Compression', { 1: 'snappy', 2: 'zlib', 3: 'zstd' }[b.readUInt8(24)] || 'none']]);
  need(op === 2013 || op === 2004 || op === 1);
  let o = op === 1 ? 36 : 21;
  if (op === 2004) o = zstr(b, 20)[1] + 8;
  if (op === 2013) for (o = 20; b.readUInt8(o) === 1;) o += 1 + b.readInt32LE(o + 1); // bulk data may come before the command
  if (op === 2013) o++;
  const f = [], m = add(client ? 'Command' : 'Reply');
  try { bson(b, o, f); } catch { /* cut off: the start is shown */ }
  m.fields = f.slice(0, 60).map(([k, v]) => [clean(k), /^(pwd|password|payload)$/i.test(k) ? HIDDEN : clean(v, 2000)]);
  const get = k => f.find(x => x[0] === k)?.[1];
  if (!f.length) return;
  if (client) { m.info = `${clean(f[0][0])}${typeof f[0][1] === 'string' ? ` ${clean(f[0][1], 100)}` : ''}${get('$db') ? ` · db ${clean(get('$db'))}` : ''}${get('filter') ? ` · ${clean(get('filter'), 200)}` : ''}`; return; }
  m.bad = get('ok') === 0;
  m.info = m.bad ? `Error ${clean(get('errmsg') || '')}` : 'Reply OK';
}

// ---------- text protocols ----------
const SMTP = /^(?:EHLO|HELO|MAIL FROM|RCPT TO|DATA|BDAT|RSET|NOOP|QUIT|VRFY|EXPN|HELP|STARTTLS|AUTH)\b/i;
const FTP = /^(?:USER|PASS|ACCT|CWD|CDUP|QUIT|REIN|PORT|PASV|EPRT|EPSV|TYPE|STRU|MODE|RETR|STOR|STOU|APPE|REST|RNFR|RNTO|ABOR|DELE|RMD|MKD|PWD|XPWD|LIST|NLST|MLSD|MLST|SITE|SYST|STAT|HELP|NOOP|FEAT|OPTS|SIZE|MDTM|AUTH|PBSZ|PROT|CCC|LANG|HOST|CLNT)\b/i;
const lines = cmds => (b, client, add) => {
  const all = b.toString('utf8', 0, 8192).split(/\r?\n/).filter(Boolean);
  if (!(client ? cmds : /^\d{3}(?:[ -]|$)/).test(all[0] || '')) return;
  const safe = l => (client ? l.replace(/^(PASS|ACCT)\s.*/i, '$1 •••').replace(/^(AUTH\s+\S+)\s.*/i, '$1 •••') : l);
  add(clean(safe(all[0])) + (all.length > 1 ? ` (+${all.length - 1} line${all.length > 2 ? 's' : ''})` : ''), all.slice(0, 50).map((l, i) => [i ? '' : client ? 'Command' : 'Reply', clean(client && i && !cmds.test(l) ? '(data)' : safe(l), 1000)]), !client && /^[45]/.test(all[0]));
};
const FACILITY = ['kern', 'user', 'mail', 'daemon', 'auth', 'syslog', 'lpr', 'news', 'uucp', 'cron', 'authpriv', 'ftp', 'ntp', 'audit', 'alert', 'clock', ...Array.from({ length: 8 }, (_, i) => `local${i}`)];
const SEVERITY = ['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'];
function syslog(b, client, add) {
  const m = /^(?:\d{1,6} )?<(\d{1,3})>(?:1 )?/.exec(b.toString('utf8', 0, 20));
  if (!m || +m[1] > 191) return;
  const sev = SEVERITY[m[1] & 7], fac = FACILITY[m[1] >> 3], text = b.toString('utf8', m[0].length);
  add(`${fac}.${sev} ${clean(text)}`, [['Facility', fac], ['Severity', sev], ['Message', clean(text, 4000)]], (m[1] & 7) < 4);
}
const SSH_MSG = { 20: 'Key exchange start', 21: 'New keys', 30: 'Key exchange', 31: 'Key exchange reply', 32: 'Key exchange', 33: 'Key exchange reply' };
function ssh(b, client, add) {
  const v = /^SSH-\d\.\d+-[^\r\n]*/.exec(b.toString('latin1', 0, 256));
  if (v) return void add(`Version ${clean(v[0])}`, [['Software', clean(v[0])]]);
  try { // the messages before encryption starts; an encrypted packet doesn't have these lengths
    const len = b.readUInt32BE(0), pad = b.readUInt8(4), t = b.readUInt8(5), d = b.subarray(6);
    need(SSH_MSG[t] && len < 35000 && pad >= 4 && pad < len - 1 && (len + 4) % 8 === 0);
    if (t === 21) need(len === pad + 2);
    else if (t !== 20) need(d.readUInt32BE(0) + 6 + pad <= len);
    const f = [];
    if (t === 20) for (let i = 0, o = 16; i < 4; i++) {
      const n = d.readUInt32BE(o), s = cut(d, o + 4, n).toString('latin1');
      need(/^[\x21-\x7e]*$/.test(s));
      f.push([['Key exchange', 'Host keys', 'Ciphers, client to server', 'Ciphers, server to client'][i], s.replace(/,/g, ', ')]);
      o += 4 + n;
    }
    add(SSH_MSG[t], f);
  } catch { add(`Encrypted (${b.length} bytes)`); }
}

// ---------- ASN.1: LDAP, Kerberos, SNMP ----------
// One value at o -> { t: tag byte, d: its content, end, whole }. The content of a cut packet is what there is.
function ber(b, o = 0) {
  const t = b.readUInt8(o); let n = b.readUInt8(o + 1), at = o + 2;
  need((t & 31) !== 31 && n !== 0x80);
  if (n & 0x80) { const k = n & 0x7f; need(k <= 4); n = b.readUIntBE(at, k); at += k; }
  return { t, d: b.subarray(at, at + n), end: at + n, whole: at + n <= b.length };
}
function* kids(b) { for (let o = 0; o < b.length;) { const x = ber(b, o); yield x; o = x.end; } }
const int = d => { need(d.length && d.length <= 6); return d.readIntBE(0, d.length); };
const text = d => clean(d.toString('utf8'), 500);
const LDAP_OP = { 0: 'Bind', 1: 'Bind result', 2: 'Unbind', 3: 'Search', 4: 'Entry', 5: 'Search done', 6: 'Modify', 7: 'Modify result', 8: 'Add', 9: 'Add result', 10: 'Delete', 11: 'Delete result', 12: 'Rename', 13: 'Rename result', 14: 'Compare', 15: 'Compare result', 16: 'Abandon', 19: 'Referral', 23: 'Extended request', 24: 'Extended result', 25: 'Intermediate' };
const LDAP_RC = { 0: 'success', 1: 'operations error', 2: 'protocol error', 3: 'time limit exceeded', 4: 'size limit exceeded', 5: 'false', 6: 'true', 7: 'authentication method not supported', 8: 'stronger authentication required', 10: 'referral', 13: 'confidentiality required', 14: 'SASL continues', 16: 'no such attribute', 19: 'constraint violation', 20: 'already has this value', 32: 'no such object', 34: 'invalid DN', 48: 'inappropriate authentication', 49: 'invalid credentials', 50: 'insufficient access', 51: 'busy', 52: 'unavailable', 53: 'unwilling to perform', 65: 'object class violation', 68: 'already exists' };
const LDAP_OK = new Set([0, 5, 6, 10, 14]);
function ldapFilter(x, depth = 0) {
  need(depth < 20);
  const t = x.t & 31, k = [0, 1, 2, 3, 4, 5, 6, 8].includes(t) ? [...kids(x.d)] : [];
  if (t < 2) return `(${'&|'[t]}${k.map(y => ldapFilter(y, depth + 1)).join('')})`;
  if (t === 2) return `(!${ldapFilter(k[0], depth + 1)})`;
  if (t === 7) return `(${text(x.d)}=*)`;
  if (t === 4) { const p = [...kids(k[1].d)]; return `(${text(k[0].d)}=${p.map((y, i) => ((y.t & 31) || i ? '*' : '') + text(y.d)).join('')}${(p.at(-1).t & 31) === 2 ? '' : '*'})`; }
  return `(${text(k[0].d)}${{ 5: '>=', 6: '<=', 8: '~=' }[t] || '='}${text(k[1]?.d || Buffer.alloc(0))})`;
}
function ldap(b, client, add) {
  for (let o = 0; o < b.length;) {
    const msg = ber(b, o);
    need(msg.t === 0x30);
    const id = ber(msg.d), op = ber(msg.d, id.end), n = op.t & 31, name = LDAP_OP[n];
    need(id.t === 2 && (op.t & 0xc0) === 0x40 && name);
    o = msg.end;
    const m = add(name, [['Message ID', int(id.d)]]), say = (k, v) => m.fields.push([k, v]);
    try {
      if (n === 10) { m.info += ` ${text(op.d)}`; say('DN', text(op.d)); continue; }
      if (n === 2 || n === 16 || n === 19) continue;
      const it = kids(op.d), next = () => { const x = it.next().value; need(x); return x; }; // lazily: a cut message still gives its first values
      if (n === 0) {
        say('Version', int(next().d));
        const who = text(next().d), a = next();
        m.info += ` ${who || '(no name)'}`; say('Name', who || '(none)');
        if (a.t === 0x80) say('Password', a.d.length ? HIDDEN : '(none, anonymous)');
        else { const mech = text(ber(a.d).d); m.info += ` · ${mech}`; say('Method', `SASL ${mech}`); }
      } else if (n === 3) {
        const base = text(next().d), scope = ['base', 'one level', 'subtree'][next().d[0]] || '?';
        m.info += ` ${base || '(root)'} · ${scope}`; say('Base', base || '(root)'); say('Scope', scope);
        next(); say('Size limit', int(next().d)); next(); next();
        const f = clean(ldapFilter(next()), 2000);
        m.info += ` · ${clean(f)}`; say('Filter', f);
        say('Attributes', [...kids(next().d)].map(x => text(x.d)).join(', ') || 'all');
      } else if ([1, 5, 7, 9, 11, 13, 15, 24].includes(n)) {
        const rc = int(next().d), what = LDAP_RC[rc] || `code ${rc}`;
        m.info += ` ${what}`; m.bad = !LDAP_OK.has(rc); say('Result', `${what} (${rc})`);
        next(); const why = text(next().d); if (why) say('Message', why);
      } else if (n === 23) { const oid = text(next().d), what = { '1.3.6.1.4.1.1466.20037': 'StartTLS', '1.3.6.1.4.1.4203.1.11.1': 'Change password', '1.3.6.1.4.1.4203.1.11.3': 'Who am I' }[oid] || oid; m.info += ` ${what}`; say('Request', what); }
      else if (n !== 25) {
        const dn = text(next().d);
        m.info += ` ${dn}`; say('DN', dn);
        if (n === 4) for (const a of kids(next().d)) { const [k, v] = [...kids(a.d)]; say(text(k.d), [...kids(v.d)].slice(0, 20).map(x => (/[\0-\x08]/.test(x.d.toString('latin1')) ? `(${x.d.length} bytes)` : text(x.d))).join(', ')); }
      }
    } catch { /* cut off: what was read is shown */ }
  }
}
const KRB_MSG = { 10: 'AS request', 11: 'AS reply', 12: 'TGS request', 13: 'TGS reply', 14: 'AP request', 15: 'AP reply', 30: 'Error' };
const KRB_ERR = { 6: 'client not found', 7: 'service not found', 12: 'policy rejects the request', 14: 'encryption type not supported', 18: 'client disabled, expired or locked', 23: 'password expired', 24: 'wrong password', 25: 'pre-authentication required', 29: 'service unavailable', 31: 'integrity check failed', 32: 'ticket expired', 33: 'ticket not yet valid', 34: 'request is a replay', 37: 'clocks differ too much', 41: 'message modified', 52: 'answer too big for UDP, use TCP', 60: 'generic error', 68: 'wrong realm' };
function kerberos(b, client, add, udp) {
  const x = ber(b, udp ? 0 : 4), n = x.t & 31, name = KRB_MSG[n];
  need(name && x.t >> 5 === 3 && (udp || b.readUInt32BE(0) === x.end - 4));
  const m = add(name), say = (k, v) => m.fields.push([k, v]);
  const tags = function* (d) { for (const y of kids(ber(d).d)) yield [y.t & 31, y.d]; };
  const princ = d => { const [, names] = [...kids(ber(d).d)]; return [...kids(ber(names.d).d)].map(y => text(y.d)).join('/'); };
  const take = (d, map) => { const got = {}; try { for (const [t, v] of tags(d)) if (map[t]) got[map[t][0]] = map[t][1](v); } catch { /* cut off */ } return got; };
  const str = d => text(ber(d).d), num = d => int(ber(d).d);
  let g = {};
  if (n === 10 || n === 12) { try { for (const [t, v] of tags(x.d)) if (t === 4) g = take(v, { 1: ['client', princ], 2: ['realm', str], 3: ['service', princ] }); } catch { /* cut off */ } }
  else if (n === 11 || n === 13) { g = take(x.d, { 3: ['realm', str], 4: ['client', princ], 5: ['service', d => take(ber(d).d, { 2: ['s', princ] }).s] }); }
  else if (n === 30) {
    g = take(x.d, { 6: ['code', num], 9: ['realm', str], 10: ['service', princ] });
    if (g.code != null) { m.info += ` ${KRB_ERR[g.code] || g.code}`; m.bad = g.code !== 25 && g.code !== 52; say('Error', `${KRB_ERR[g.code] || 'code'} (${g.code})`); }
  }
  if (g.client) { m.info += ` ${g.client}`; say('Client', g.client); }
  if (g.service) { m.info += `${g.client ? ' →' : ''} ${g.service}`; say('Service', g.service); }
  if (g.realm) { m.info += ` · ${g.realm}`; say('Realm', g.realm); }
}
const SNMP_PDU = ['Get', 'Get next', 'Response', 'Set', 'Trap', 'Get bulk', 'Inform', 'Trap', 'Report'];
const SNMP_ERR = ['', 'too big', 'no such name', 'bad value', 'read only', 'general error', 'no access', 'wrong type', 'wrong length', 'wrong encoding', 'wrong value', 'no creation', 'inconsistent value', 'resource unavailable', 'commit failed', 'undo failed', 'authorization error', 'not writable', 'inconsistent name'];
function oid(d) {
  const out = [];
  let n = 0;
  for (const x of d) { n = n * 128 + (x & 127); if (!(x & 128)) { if (out.length) out.push(n); else { const a = Math.min(2, Math.floor(n / 40)); out.push(a, n - a * 40); } n = 0; } }
  return out.join('.');
}
function snmpValue({ t, d }) {
  if (t === 4) return /[\0-\x08\x0e-\x1f\x7f-\xff]/.test(d.toString('latin1')) ? d.subarray(0, 64).toString('hex') : text(d);
  if (t === 6) return oid(d);
  if (t === 0x40 && d.length === 4) return ip4(d);
  if (t === 0x43) { const s = Math.floor(d.readUIntBE(0, d.length) / 100); return `${Math.floor(s / 86400)}d ${Math.floor(s / 3600) % 24}h ${Math.floor(s / 60) % 60}m ${s % 60}s`; }
  if (t === 2) return int(d);
  if (t === 0x41 || t === 0x42 || t === 0x46) return String(BigInt(`0x${d.toString('hex') || '0'}`));
  return { 5: '', 0x80: 'no such object', 0x81: 'no such instance', 0x82: 'end of the list' }[t] ?? `(${d.length} bytes)`;
}
function snmp(b, client, add) {
  const s = ber(b), v = ber(s.d), ver = int(v.d);
  need(s.t === 0x30 && v.t === 2 && [0, 1, 3].includes(ver));
  const c = ber(s.d, v.end);
  if (ver === 3) {
    const m = add('Version 3', [['Version', '3']]), sec = ber(s.d, c.end), user = [...kids(ber(sec.d).d)][3], enc = ber(s.d, sec.end).t === 4;
    if (user) { m.info += user.d.length ? ` ${text(user.d)}` : ''; m.fields.push(['User name', text(user.d) || '(none)']); }
    m.fields.push(['Encrypted', enc ? 'yes' : 'no']); if (enc) m.info += ' (encrypted)';
    return;
  }
  const p = ber(s.d, c.end), n = p.t & 31, name = SNMP_PDU[n];
  need(c.t === 4 && (p.t & 0xe0) === 0xa0 && name);
  const m = add(name, [['Version', ver ? '2c' : '1'], ['Community', text(c.d)]]), k = [...kids(p.d)];
  if (n === 4) { m.info += ` ${oid(k[0].d)}`; m.fields.push(['Enterprise', oid(k[0].d)], ['Agent', ip4(k[1].d)], ['Trap', `${int(k[2].d)}.${int(k[3].d)}`]); }
  else if (n !== 5 && int(k[1].d)) { const e = SNMP_ERR[int(k[1].d)] || `error ${int(k[1].d)}`; m.info += ` (${e})`; m.bad = true; m.fields.push(['Error', e]); }
  const vars = [...kids(k.at(-1).d)].map(x => { const [o, y] = [...kids(x.d)]; return [oid(o.d), snmpValue(y)]; });
  m.fields.push(...vars);
  m.info += vars.slice(0, 3).map(([o, y]) => ` ${o}${y === '' ? '' : `=${clean(y, 100)}`}`).join(',') + (vars.length > 3 ? ` +${vars.length - 3}` : '');
}

// ---------- Windows: SMB, RDP ----------
const SMB_CMD = ['Negotiate', 'Sign in', 'Sign out', 'Connect share', 'Disconnect share', 'Open', 'Close', 'Flush', 'Read', 'Write', 'Lock', 'Control', 'Cancel', 'Echo', 'List folder', 'Watch folder', 'Get info', 'Set info', 'Break lock'];
const SMB_ERR = { 0x103: 'pending', 0x80000005: 'more data', 0x80000006: 'no more files', 0xc000000d: 'invalid parameter', 0xc000000f: 'no such file', 0xc0000011: 'end of file', 0xc0000016: 'continues', 0xc0000022: 'access denied', 0xc0000034: 'name not found', 0xc0000035: 'name already exists', 0xc000003a: 'path not found', 0xc0000043: 'in use by another program', 0xc000006d: 'wrong user name or password', 0xc000006e: 'account restriction', 0xc0000071: 'password expired', 0xc0000072: 'account disabled', 0xc00000bb: 'not supported', 0xc00000cc: 'share not found', 0xc0000203: 'session ended', 0xc0000225: 'not found', 0xc0000234: 'account locked' };
const SMB_FINE = new Set([0, 0x103, 0x80000005, 0x80000006, 0xc0000011, 0xc0000016]);
function smb(b, client, add) {
  need(b.readUInt8(0) === 0);
  let h = b.subarray(4);
  const sig = h.readUInt32BE(0);
  if (sig === 0xfd534d42) return void add('Encrypted (SMB 3)');
  if (sig === 0xfc534d42) return void add('Compressed (SMB 3)');
  if (sig === 0xff534d42) return void add(h.readUInt8(4) === 0x72 ? 'SMB 1 negotiate' : `SMB 1 command ${h[4]}`);
  for (;;) {
    need(h.readUInt32BE(0) === 0xfe534d42 && h.readUInt16LE(4) === 64);
    const st = h.readUInt32LE(8), cmd = h.readUInt16LE(12), reply = h.readUInt32LE(16) & 1, next = h.readUInt32LE(20), d = h.subarray(64), name = SMB_CMD[cmd];
    need(name);
    const m = add(`${name}${reply ? ' reply' : ''}`, [['Command', name]]), say = (k, v) => { m.info += ` ${clean(v)}`; m.fields.push([k, clean(v, 1000)]); };
    if (reply && st) { say('Status', SMB_ERR[st] || `0x${st.toString(16)}`); m.bad = st >= 0x80000000 && !SMB_FINE.has(st); }
    try {
      if (!reply && cmd === 3) say('Share', utf16(cut(h, d.readUInt16LE(4), d.readUInt16LE(6))));
      if (!reply && cmd === 5) say('File', utf16(cut(h, d.readUInt16LE(44), d.readUInt16LE(46))) || '(the share itself)');
      if (!reply && cmd === 14) say('Pattern', utf16(cut(h, d.readUInt16LE(24), d.readUInt16LE(26))));
      if (!reply && (cmd === 8 || cmd === 9)) m.fields.push(['Length', d.readUInt32LE(4)], ['Offset', String(d.readBigUInt64LE(8))]);
      if (reply && !st && cmd === 0) { const v = d.readUInt16LE(4); say('Version', { 0x202: '2.0.2', 0x210: '2.1', 0x2ff: '2.x', 0x300: '3.0', 0x302: '3.0.2', 0x311: '3.1.1' }[v] || `0x${v.toString(16)}`); }
      if (!reply && cmd === 1) {
        const at = d.indexOf('NTLMSSP\0', 0, 'latin1'), nt = d.subarray(at), s = o => utf16(cut(nt, nt.readUInt32LE(o + 4), nt.readUInt16LE(o)));
        if (at >= 0 && nt.readUInt32LE(8) === 3) say('User name', [s(28), s(36)].filter(Boolean).join('\\') || '(anonymous)');
      }
    } catch { /* cut off */ }
    if (!next) return;
    h = h.subarray(next);
  }
}
const RDP_SEC = v => [[1, 'TLS'], [2, 'NLA'], [8, 'NLA with early sign-in']].filter(([k]) => v & k).map(x => x[1]).join(', ') || 'standard RDP security';
function rdp(b, client, add) {
  need(b.readUInt8(0) === 3 && b.readUInt8(1) === 0 && b.readUInt16BE(2) >= 7);
  const t = b.readUInt8(5) & 0xf0, d = b.subarray(11, b.readUInt16BE(2));
  if (t === 0xf0) return void add('Data');
  need(t === 0xe0 || t === 0xd0);
  const m = add(t === 0xe0 ? 'Connect' : 'Connect reply'), user = /^Cookie: mstshash=([^\r\n]*)/.exec(d.toString('latin1'));
  if (user) { m.info += ` ${clean(user[1])}`; m.fields.push(['User name (may be shortened)', clean(user[1])]); }
  const at = d.indexOf('\r\n'), n = d.subarray(at < 0 ? 0 : at + 2);
  if (n.length < 8) return;
  const v = n.readUInt32LE(4);
  if (n[0] === 3) { const e = { 1: 'TLS required by the server', 2: 'TLS not allowed by the server', 3: 'no certificate on the server', 5: 'NLA required by the server' }[v] || `code ${v}`; m.info += ` refused: ${e}`; m.bad = true; m.fields.push(['Refused', e]); }
  else if (n[0] < 3) { m.info += ` · ${RDP_SEC(v)}`; m.fields.push([n[0] === 1 ? 'Security offered' : 'Security chosen', RDP_SEC(v)]); }
}

// ---------- DHCP ----------
const DHCP_MSG = ['', 'Discover', 'Offer', 'Request', 'Decline', 'ACK', 'NAK', 'Release', 'Inform'];
function dhcp(b, client, add) {
  const op = b.readUInt8(0);
  need((op === 1 || op === 2) && b.readUInt32BE(236) === 0x63825363);
  const m = add(op === 1 ? 'Request' : 'Reply'), f = m.fields, zero = '0.0.0.0', mac = b.toString('hex', 28, 34).match(/../g).join(':'), your = ip4(b.subarray(16)), mine = ip4(b.subarray(12)), o = {};
  for (let i = 240; i + 1 < b.length && b[i] !== 255;) { if (!b[i]) { i++; continue; } o[b[i]] = b.subarray(i + 2, i + 2 + b[i + 1]); i += 2 + b[i + 1]; }
  const ips = d => Array.from({ length: Math.floor(d.length / 4) }, (_, i) => ip4(d.subarray(i * 4))).join(', ');
  if (o[53]) m.info = DHCP_MSG[o[53][0]] || `type ${o[53][0]}`;
  m.bad = o[53]?.[0] === 6 || o[53]?.[0] === 4;
  const addr = your !== zero ? your : o[50] ? ips(o[50]) : mine !== zero ? mine : '';
  m.info += `${addr ? ` ${addr}` : ''} · ${mac}${o[12] ? ` · ${text(o[12])}` : ''}`;
  f.push(['Client', mac], ['Transaction', `0x${b.toString('hex', 4, 8)}`]);
  if (your !== zero) f.push(['Address given', your]);
  for (const [k, name, v] of [[50, 'Address wanted', ips], [12, 'Host name', text], [54, 'DHCP server', ips], [51, 'Lease', d => `${d.readUInt32BE(0)} s`], [1, 'Subnet mask', ips], [3, 'Router', ips], [6, 'DNS servers', ips], [15, 'Domain', text], [60, 'Vendor', text], [56, 'Message', text]]) if (o[k]?.length) f.push([name, v(o[k])]);
}

const TCP = { 5432: ['PostgreSQL', postgres], 3306: ['MySQL', mysql], 6379: ['Redis', redis], 27017: ['MongoDB', mongo], 22: ['SSH', ssh], 25: ['SMTP', lines(SMTP)], 587: ['SMTP', lines(SMTP)], 21: ['FTP', lines(FTP)],
  389: ['LDAP', ldap], 3268: ['LDAP', ldap], 88: ['Kerberos', kerberos], 445: ['SMB', smb], 139: ['SMB', smb], 3389: ['RDP', rdp], 514: ['Syslog', syslog], 601: ['Syslog', syslog] };
const UDP = { 389: ['LDAP', ldap], 88: ['Kerberos', kerberos], 161: ['SNMP', snmp], 162: ['SNMP', snmp], 514: ['Syslog', syslog], 67: ['DHCP', dhcp], 68: ['DHCP', dhcp] };
// The messages in one packet's data -> { proto, msgs: [{ info, fields, bad }] }, or null when no reader knows it.
function readApp(b, sp, dp, udp = false) {
  const table = udp ? UDP : TCP, tries = [[table[dp], true], [table[sp], false]];
  if (!udp && b.toString('latin1', 0, 4) === 'SSH-') tries.unshift([TCP[22], true]); // any port
  for (const [p, client] of tries) {
    if (!p) continue;
    const msgs = [];
    try { p[1](b, client, (info, fields = [], bad = false) => { const m = { info, fields, bad }; msgs.push(m); return m; }, udp); } catch { /* cut off, or something else: the messages read so far stay */ }
    if (msgs.length) return { proto: p[0], msgs };
  }
  return null;
}
module.exports = { readApp };
