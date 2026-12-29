/* global api, el, ask, toast, cleanErr */
// Sniffer (feature 'sniffer'): the packet list of a server tab. The capture and the decoding are in main (sniffer.js; Windows:
// pktmon.js, where packets show only after Stop).
const SNIFF_PRESETS = [['', 'Everything'], ['port 53', 'DNS'], ['tcp port 80 or tcp port 443', 'Web (HTTP, HTTPS)'], ['icmp or icmp6', 'Ping (ICMP)'], ['tcp port 1883', 'MQTT'], ['tcp[tcpflags] & (tcp-syn|tcp-rst) != 0', 'TCP opens and resets']];
const SNIFF_WIN = { 'tcp[tcpflags] & (tcp-syn|tcp-rst) != 0': 'tcp syn or tcp rst' }; // the same preset in the words Windows takes
const SNIFF_END = { time: 'Stopped at the 10 minute limit', size: 'Stopped at the 100 MB limit', packets: 'Stopped at the 50,000 packet limit', lost: 'The connection to the server was lost' };
// Hidden on screen only (the capture and Save keep every packet): kind -> does packet r match value v.
const sniffHost = a => (a.startsWith('[') ? a.slice(1, a.indexOf(']')) : /^[\d.]+:\d+$/.test(a) ? a.split(':')[0] : a); // address without its port
const sniffText = r => `${r.src} ${r.dst} ${r.proto} ${r.info}`.toLowerCase();
const sniffPair = r => [r.src, r.dst].sort().join(' ↔ ');
const SNIFF_HIDE = {
  proto: (r, v) => r.proto === v,
  host: (r, v) => sniffHost(r.src) === v || sniffHost(r.dst) === v,
  pair: (r, v) => sniffPair(r) === v,
  text: (r, v) => sniffText(r).includes(v.toLowerCase()),
};
const SNIFF_ROW = 22; // px, same as .snfrow
const sniffPanels = new Map(); // capture id -> { data(rows), end(result) }
api.sniff.onData((id, rows) => sniffPanels.get(id)?.data(rows));
api.sniff.onEnd((id, r) => sniffPanels.get(id)?.end(r));

function initSniffer(root, connId) {
  const c = { id: null, state: 'idle', rows: [], shown: null, sel: -1, saved: true, bytes: 0, hide: [], ready: false, windows: false, raf: 0, asked: 0 }; // shown: indexes that pass Find and Hide, null = all. hide: [[kind, value]]
  const iface = el('select', { className: 'snfIf', title: 'Network interface on the server' });
  iface.setAttribute('aria-label', 'Network interface');
  const filter = el('input', { className: 'snfFilter mono', placeholder: 'Capture filter, e.g. port 443 and host 10.0.0.5', title: 'tcpdump filter: only matching packets are captured. Empty = everything', spellcheck: false, maxLength: 1000,
    onkeydown: e => { if (e.key === 'Enter' && !go.disabled && c.state === 'idle') start(); } });
  const preset = el('select', { title: 'Common capture filters', onchange: () => { if (preset.value !== '-') filter.value = (c.windows && SNIFF_WIN[preset.value]) || preset.value; preset.value = '-'; } },
    el('option', { value: '-', textContent: 'Presets…' }), ...SNIFF_PRESETS.map(([value, textContent]) => el('option', { value, textContent })));
  const go = el('button', { className: 'primary', onclick: () => (c.state === 'idle' ? start() : stop()) });
  const find = el('input', { type: 'search', className: 'snfFind', placeholder: 'Find in captured packets…', spellcheck: false, oninput: () => { c.shown = null; refilter(); } });
  const hideIn = el('input', { className: 'snfFind', placeholder: 'Hide packets containing…', title: 'Type text and press Enter to hide matching packets on screen. The capture keeps them. Right-click a packet for more', spellcheck: false, maxLength: 200,
    onkeydown: e => { if (e.key === 'Enter' && hideIn.value.trim()) { hide('text', hideIn.value.trim()); hideIn.value = ''; } } });
  const chips = el('div', { className: 'snfchips', hidden: true });
  const top = el('button', { textContent: 'Top talkers', title: 'Who sends the most in this capture', onclick: () => talkers() });
  const save = el('button', { textContent: 'Save…', title: 'Save the capture as a .pcap file', onclick: () => out('save') });
  const open = el('button', { textContent: 'Open in Wireshark', title: 'While capturing, Wireshark also follows new packets live (Linux and macOS servers)', onclick: () => out('open') });
  const sum = el('div', { className: 'snfsum muted' }), msg = el('div', { className: 'snfmsg muted' });
  sum.setAttribute('role', 'status');
  const win = el('div', { className: 'snfwin' }), spacer = el('div', { className: 'snfspace' }, win);
  const list = el('div', { className: 'snflist mono', tabIndex: 0, onscroll: () => paint(), onkeydown: keys }, spacer);
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Captured packets');
  const detail = el('div', { className: 'snfdetail' });
  const fold = el('button', { className: 'snffold', onclick: () => { c.folded = !folded(); try { localStorage.setItem('snifferFold', c.folded ? '1' : ''); } catch { /* not remembered */ } paintFold(); } });
  const box = el('div', { className: 'snfbox', hidden: true }, fold, detail);
  const folded = () => { try { return c.folded ?? localStorage.getItem('snifferFold') === '1'; } catch { return !!c.folded; } };
  function paintFold() {
    const f = folded(), r = c.rows[c.sel];
    fold.replaceChildren(el('b', { textContent: 'Packet details' }), el('span', { className: 'snffoldsum', textContent: f && r ? `${r.proto} · ${r.src} → ${r.dst}` : '' }), el('span', { className: 'snffoldbtn', textContent: f ? '▴ Show details' : '▾ Minimize' }));
    fold.title = f ? 'Show the packet details' : 'Minimize the packet details to this bar';
    fold.setAttribute('aria-expanded', String(!f));
    box.classList.toggle('folded', f);
    detail.hidden = f;
  }
  root.replaceChildren(el('div', { className: 'stwrap snfwrap' },
    el('div', { className: 'sthead' }, el('h2', { textContent: 'Sniffer' }), iface, filter, preset, go),
    el('div', { className: 'sthead' }, sum, el('span', { className: 'grow' }), find, hideIn, top, save, open), chips, msg,
    el('div', { className: 'snfrow snfhead mono' }, ...['Time', 'Source', 'Destination', 'Protocol', 'Length', 'Info'].map(textContent => el('span', { textContent }))), list, box));
  new ResizeObserver(() => paint()).observe(list);

  const count = () => (c.shown ? c.shown.length : c.rows.length);
  const at = k => (c.shown ? c.shown[k] : k);
  const say = (text, err = false) => { msg.textContent = text; msg.classList.toggle('dkerr', err); msg.hidden = !text; };

  async function load() { // each time the tab opens, until the interfaces are known
    if (c.ready || !connId()) return;
    go.disabled = true;
    say('Checking the server…');
    try {
      const r = await api.sniff.ifaces(connId());
      const had = iface.value;
      iface.replaceChildren(...r.ifaces.map(i => el('option', { value: i, textContent: i === 'any' ? 'any (all interfaces)' : i === 'nics' ? 'All adapters' : i })));
      if (r.ifaces.includes(had)) iface.value = had;
      c.windows = !!r.windows;
      if (c.windows) filter.title = 'Only matching packets are captured, e.g. port 443, tcp port 80, host 10.0.0.5, joined with "and" / "or". Empty = everything';
      c.ready = c.windows ? !r.problem : r.tcpdump && r.ifaces.length > 0;
      say(c.ready ? '' : c.windows ? r.problem : !r.tcpdump ? `tcpdump is not installed on this server.${r.install ? ` Install it with: sudo ${r.install}` : ''} Then open this tab again.` : 'No network interfaces found on this server.', !c.ready);
    } catch (err) { say(cleanErr(err), true); }
    head();
  }
  function head() {
    go.textContent = { idle: '▶ Start', starting: 'Starting…', on: '■ Stop', stopping: 'Stopping…' }[c.state];
    go.disabled = c.state === 'starting' || c.state === 'stopping' || (c.state === 'idle' && (!c.ready || !connId()));
    iface.disabled = filter.disabled = preset.disabled = c.state !== 'idle';
    top.disabled = save.disabled = open.disabled = !c.rows.length;
    const n = c.rows.length.toLocaleString();
    sum.textContent = !c.id ? '' : `${n} packet${c.rows.length === 1 ? '' : 's'}${c.shown ? ` · ${c.shown.length.toLocaleString()} shown` : ''} · ${(c.bytes / 1e6).toFixed(1)} MB${c.dropped ? ` · ${c.dropped.toLocaleString()} dropped by the server` : ''}${c.state === 'on' ? (c.windows ? ' · recording' : ' · capturing') : ''}`;
  }
  async function start() {
    if (c.rows.length && !c.saved && !(await ask({ title: 'Start a new capture?', ok: 'Discard and start', danger: true, body: `The ${c.rows.length.toLocaleString()} captured packets were not saved and will be deleted.` }))) return;
    if (c.state !== 'idle' || !connId()) return;
    drop();
    const id = crypto.randomUUID();
    Object.assign(c, { id, state: 'starting', rows: [], shown: null, sel: -1, saved: true, bytes: 0, dropped: 0 });
    box.hidden = true;
    say('');
    sniffPanels.set(id, { data, end });
    refilter();
    try {
      await api.sniff.start(connId(), { id, iface: iface.value, filter: filter.value });
      if (c.id === id && c.state === 'starting') { c.state = 'on'; if (!c.rows.length) say(c.windows ? 'Recording on the server. Windows can\'t send packets live: they show here when you press Stop.' : 'Waiting for packets… EranTerm\'s own SSH connection is left out.'); }
    } catch (err) { if (c.id === id) { c.state = 'idle'; say(cleanErr(err), true); } }
    head();
  }
  function stop() { if (c.state === 'on') { c.state = 'stopping'; if (c.windows) say('Getting the packets from the server…'); api.sniff.stop(c.id); head(); } }
  function data(rows) {
    if (!c.rows.length) say('');
    c.saved = false;
    const stick = list.scrollTop + list.clientHeight >= list.scrollHeight - SNIFF_ROW;
    for (const r of rows) {
      c.rows.push(r);
      c.bytes += r.len;
      if (c.shown && matches(r)) c.shown.push(c.rows.length - 1);
    }
    size();
    if (stick) list.scrollTop = list.scrollHeight;
    head();
    paint();
  }
  function end(r) {
    c.state = 'idle';
    c.dropped = r.dropped;
    say(r.error || SNIFF_END[r.reason] || (c.rows.length ? '' : 'No packets matched.'), !!r.error);
    head();
  }
  const matches = r => sniffText(r).includes(find.value.trim().toLowerCase()) && !c.hide.some(([k, v]) => SNIFF_HIDE[k](r, v));
  function hide(kind, value) {
    if (!c.hide.some(([k, v]) => k === kind && v === value)) c.hide.push([kind, value]);
    paintChips();
  }
  function paintChips() { // each rule can be taken back; they stay for the next capture in this tab
    chips.hidden = !c.hide.length;
    const drop = (textContent, title, fn) => el('button', { className: 'sm', textContent, title, onclick: () => { fn(); paintChips(); } });
    chips.replaceChildren(el('span', { className: 'muted', textContent: 'Hidden:' }),
      ...c.hide.map((h, i) => drop(`${h[0] === 'text' ? `"${h[1]}"` : h[1]} ✕`, 'Show these packets again', () => c.hide.splice(i, 1))),
      ...(c.hide.length > 1 ? [drop('Show all', 'Show every hidden packet again', () => { c.hide = []; })] : []));
    refilter();
  }
  async function menu(r, n) {
    const src = sniffHost(r.src), dst = sniffHost(r.dst);
    const items = [['proto', r.proto, `Hide all ${r.proto} packets`], ['pair', sniffPair(r), 'Hide this conversation'], ['host', src, `Hide everything from or to ${src}`], ['host', dst, `Hide everything from or to ${dst}`]]
      .filter(([, v], i) => v && (i !== 3 || src !== dst) && (i !== 1 || (r.src && r.dst)));
    const id = await api.menu([...(r.isTcp ? [{ id: 'stream', label: 'Follow TCP stream' }, { sep: true }] : []), ...items.map(([, , label], i) => ({ id: String(i), label }))]);
    if (id === 'stream') return stream(n, r);
    if (items[id]) hide(items[id][0], items[id][1]);
  }
  function refilter() {
    c.shown = find.value.trim() || c.hide.length ? c.rows.flatMap((r, i) => (matches(r) ? [i] : [])) : null;
    size(); head(); paint();
  }
  const size = () => { spacer.style.height = count() * SNIFF_ROW + 'px'; };
  // Only the rows on screen are in the page, so 50,000 packets scroll like 50.
  function paint() { c.raf ||= requestAnimationFrame(() => {
    c.raf = 0;
    const from = Math.max(0, Math.floor(list.scrollTop / SNIFF_ROW) - 5), to = Math.min(count(), from + Math.ceil(list.clientHeight / SNIFF_ROW) + 10);
    win.style.top = from * SNIFF_ROW + 'px';
    win.replaceChildren(...Array.from({ length: Math.max(0, to - from) }, (_, k) => {
      const n = at(from + k), r = c.rows[n], d = new Date(r.ts * 1000);
      const row = el('div', { className: `snfrow${n === c.sel ? ' on' : ''}${r.bad ? ' bad' : ''}`, onclick: () => pick(from + k), ondblclick: () => { if (r.isTcp) stream(n, r); }, oncontextmenu: e => { e.preventDefault(); menu(r, n); } },
        ...[`${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`, r.src, r.dst, r.proto, r.len, r.info].map(t => el('span', { textContent: t, title: String(t) })));
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(n === c.sel));
      return row;
    }));
  }); }
  async function pick(k) {
    if (k < 0 || k >= count()) return;
    const n = c.sel = at(k), ask1 = ++c.asked, y = k * SNIFF_ROW;
    box.hidden = false;
    paintFold();
    if (y < list.scrollTop) list.scrollTop = y;
    else if (y + SNIFF_ROW > list.scrollTop + list.clientHeight) list.scrollTop = y + SNIFF_ROW - list.clientHeight;
    paint();
    try {
      const d = await api.sniff.packet(c.id, n);
      if (ask1 !== c.asked) return; // another packet was picked meanwhile
      const last = d.layers.length - 1, app = d.layers.findIndex(l => l[0] === 'TCP' || l[0] === 'UDP') + 1; // open: what the program said, else the last layer
      detail.replaceChildren(
        el('div', { className: 'snflayers' }, ...d.layers.map(([name, fields], i) => el('details', { open: i === last || (app > 0 && i >= app) }, el('summary', { textContent: name }),
          ...fields.map(([f, v]) => el('div', { className: 'snff' }, el('span', { className: 'muted', textContent: f }), el('span', { className: 'mono', textContent: v })))))),
        el('pre', { className: 'snfhex mono', textContent: d.hex }));
    } catch (err) { detail.replaceChildren(el('p', { className: 'muted', textContent: cleanErr(err) })); }
  }
  function keys(e) {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 20, PageUp: -20 }[e.key];
    if (!step || !count()) return;
    e.preventDefault();
    const cur = c.shown ? c.shown.indexOf(c.sel) : c.sel;
    pick(cur < 0 ? 0 : Math.min(count() - 1, Math.max(0, cur + step)));
  }
  async function out(how) {
    try {
      const f = await api.sniff[how](c.id);
      if (how === 'open' && f === 'live') toast('Wireshark is following this capture live');
      if (how === 'save' && f) { c.saved = c.state === 'idle'; toast(`Saved ${f}`); }
    } catch (err) { toast(cleanErr(err), true); }
  }
  // One dialog for both windows; removed from the page when it closes.
  function win2(title, ...kids) {
    const d = el('dialog', { className: 'snfdlg', onclose: () => d.remove() }, el('div', { className: 'sthead' }, el('h3', { textContent: title }), el('span', { className: 'grow' }), ...kids.shift(), el('button', { textContent: 'Close', onclick: () => d.close() })), ...kids);
    document.body.append(d);
    d.showModal();
    return d;
  }
  // Everything both sides said in one TCP connection.
  async function stream(n) {
    const id = c.id, body = el('div', { className: 'snfstream mono', tabIndex: 0 }), note = el('div', { className: 'muted' });
    const how = el('select', { title: 'Show the data as', onchange: () => fill() }, el('option', { value: '', textContent: 'Text' }), el('option', { value: '1', textContent: 'Hex' }));
    win2('TCP stream', [how], note, body);
    async function fill() {
      try {
        const s = await api.sniff.stream(id, n, !!how.value);
        note.replaceChildren(el('span', { className: 'snfcl', textContent: `■ ${s.client}` }), ' → ', el('span', { className: 'snfsv', textContent: `■ ${s.server}` }), ` · ${s.bytes.toLocaleString()} bytes${s.full ? ' (the first 1 MB)' : ''}`);
        body.replaceChildren(...(s.chunks.length ? s.chunks.map(k => (k.missing != null ? el('div', { className: 'muted', textContent: `[${k.missing.toLocaleString()} bytes were not captured]` })
          : el('pre', { className: k.fwd ? 'snfcl' : 'snfsv', textContent: k.text }))) : [el('p', { className: 'muted', textContent: 'No data in this connection, only TCP control packets.' })]));
      } catch (err) { note.textContent = cleanErr(err); }
    }
    fill();
  }
  // Counted over the packets on screen, so Find and Hidden narrow it.
  function talkers() {
    const rows = c.shown ? c.shown.map(i => c.rows[i]) : [...c.rows], total = rows.reduce((s, r) => s + r.len, 0) || 1;
    const by = el('select', { title: 'Count by', onchange: () => fill() }, ...[['host', 'By address'], ['pair', 'By conversation'], ['proto', 'By protocol']].map(([value, textContent]) => el('option', { value, textContent })));
    const body = el('tbody'), size = b => (b < 1e3 ? `${b} B` : b < 1e6 ? `${(b / 1e3).toFixed(1)} KB` : `${(b / 1e6).toFixed(1)} MB`);
    const keys = { host: r => new Set([sniffHost(r.src), sniffHost(r.dst)]), pair: r => [[sniffHost(r.src), sniffHost(r.dst)].sort().join(' ↔ ')], proto: r => [r.proto] };
    function fill() {
      const m = new Map();
      for (const r of rows) for (const k of keys[by.value](r)) { const x = m.get(k) || { n: 0, b: 0 }; x.n++; x.b += r.len; m.set(k, x); }
      body.replaceChildren(...[...m].sort((a, b) => b[1].b - a[1].b).slice(0, 50).map(([k, x]) => el('tr', {}, el('td', { className: 'mono', textContent: k || '(none)' }), el('td', { className: 'r', textContent: x.n.toLocaleString() }), el('td', { className: 'r', textContent: size(x.b) }), el('td', { className: 'r', textContent: `${(x.b / total * 100).toFixed(1)}%` }))));
    }
    fill();
    win2('Top talkers', [by], el('div', { className: 'muted', textContent: `${rows.length.toLocaleString()} packets, ${size(total)}${c.shown ? ' (only those shown)' : ''}. An address counts what it sent and received.` }),
      el('div', { className: 'snfstream' }, el('table', { className: 'grid' }, el('thead', {}, el('tr', {}, ...['', 'Packets', 'Data', 'Share'].map((textContent, i) => el('th', { className: i ? 'r' : '', textContent })))), body)));
  }
  function drop() { if (c.id) { sniffPanels.delete(c.id); api.sniff.close(c.id); c.id = null; } }
  function dispose() { drop(); Object.assign(c, { state: 'idle', rows: [], shown: null, sel: -1, saved: true }); box.hidden = true; size(); head(); paint(); }
  head();
  return { load, dispose, head };
}
