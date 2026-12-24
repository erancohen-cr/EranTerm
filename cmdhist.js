// Undocked command History window. The terminal page owns the list and sends it here (chist:state); every change made
// here goes back as an op (chist:op) and returns as a new state.
const key = new URLSearchParams(location.search).get('key');
const $ = s => document.querySelector(s);
const op = (o, a) => api.chist.op(key, o, a);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null)); return e; };
const btn = (text, title, fn, cls = 'icon') => el('button', { type: 'button', className: cls, title, textContent: text, onclick: e => { e.stopPropagation(); fn(); } });
let st = { title: 'History', list: [], empty: '', canImport: false, busy: false }, editing = null;

const use = c => { navigator.clipboard.writeText(c).catch(() => {}); op('use', c); }; // copy here: this window has the focus
// Columns after # / Date / Time / Command appear only when the data has them (a server's shell history does).
const COLS = [
  { k: 'num', label: '#', w: '60px' }, { k: 'date', label: 'Date', w: '130px', type: 'date' }, { k: 'time', label: 'Time', w: '84px' },
  { k: 'sh', label: 'Shell', w: '100px', opt: true }, { k: 'ln', label: 'Server #', w: '84px', opt: true }, { k: 'd', label: 'Took (s)', w: '76px', opt: true },
  { k: 'c', label: 'Command' }];
const filters = {};
let sort = null, rows = [], shown = [], cols = [], head = '';

function row(r) {
  const x = r.x;
  const cell = col => {
    if (col.k !== 'c') return el('td', { className: 'n', textContent: r[col.k] });
    if (editing === x.c) {
      const inp = el('input', { value: x.c, spellcheck: false, title: 'Enter: save, Esc: cancel' });
      const done = save => { editing = null; if (save) op('edit', { from: x.c, to: inp.value }); paint(); };
      inp.onkeydown = e => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); };
      inp.onblur = () => editing === x.c && done(false);
      setTimeout(() => { inp.focus(); inp.select(); });
      return el('td', { className: 'cmd' }, inp);
    }
    return el('td', { className: 'cmd', tabIndex: 0, textContent: x.c, title: `${x.c}\nDouble-click: copy and paste to the terminal`,
      ondblclick: () => use(x.c), onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); use(x.c); } } });
  };
  return el('tr', { className: x.p ? 'pinned' : '' }, ...cols.map(cell), el('td', { className: 'acts' },
    btn('📌', x.p ? 'Unpin' : 'Pin to the top', () => op('pin', x.c), 'icon pin'),
    btn('✎', 'Edit', () => { editing = x.c; paint(); }),
    btn('×', 'Delete', () => op('del', x.c))));
}
// Header and filter boxes: rebuilt only when the columns or the shell list change, so typing in a filter keeps the focus.
function paintHead() {
  const shells = [...new Set(rows.map(r => r.sh).filter(Boolean))].sort();
  cols = COLS.filter(c => !c.opt || rows.some(r => r[c.k] !== ''));
  for (const k of Object.keys(filters)) if (!cols.some(c => c.k === k) || (k === 'sh' && !shells.includes(filters[k]))) delete filters[k];
  if (sort && !cols.some(c => c.k === sort.k)) sort = null;
  const sig = JSON.stringify([cols.map(c => c.k), shells]);
  if (sig === head) return;
  head = sig;
  const filter = c => {
    const props = { value: filters[c.k] || '', title: `Filter by ${c.label}`, ariaLabel: `Filter by ${c.label}` };
    const set = e => { filters[c.k] = e.target.value; paintBody(); };
    if (c.k === 'sh') {
      const sel = el('select', { title: props.title, ariaLabel: props.ariaLabel, onchange: set }, el('option', { value: '', textContent: 'All' }), ...shells.map(v => el('option', { value: v, textContent: v })));
      sel.value = props.value;
      return sel;
    }
    const inp = el('input', { ...props, type: c.type || 'search', spellcheck: false, placeholder: c.k === 'c' ? 'Filter commands…' : '', oninput: set });
    if (c.k === 'c') inp.onkeydown = e => { if (e.key === 'Enter' && shown[0]) { e.preventDefault(); use(shown[0].c); } };
    return inp;
  };
  // click: ascending, again: descending, third: back to the normal order
  const sortBy = k => { sort = sort?.k !== k ? { k, dir: 1 } : sort.dir === 1 ? { k, dir: -1 } : null; paintBody(); };
  $('colgroup').replaceChildren(...[...cols, { w: '84px' }].map(c => { const e = el('col'); if (c.w) e.style.width = c.w; return e; }));
  $('thead').replaceChildren(
    el('tr', {}, ...cols.map(c => el('th', { scope: 'col' }, el('button', { type: 'button', textContent: c.label, title: `Sort by ${c.label}`, onclick: () => sortBy(c.k) }))), el('th')),
    el('tr', {}, ...cols.map(c => el('th', {}, filter(c))), el('th')));
}
function paintBody() {
  shown = histView(rows, filters, sort);
  [...$('thead').rows[0].cells].forEach((th, i) => {
    const c = cols[i];
    if (!c) return;
    const on = sort?.k === c.k;
    if (on) th.setAttribute('aria-sort', sort.dir === 1 ? 'ascending' : 'descending'); else th.removeAttribute('aria-sort');
    th.firstChild.textContent = c.label + (on ? (sort.dir === 1 ? ' ▲' : ' ▼') : '');
  });
  $('tbody').replaceChildren(...shown.slice(0, 500).map(row));
  $('#csv').disabled = !shown.length;
  $('#note').textContent = st.busy ? 'Importing the shell history from the server…' : !st.list.length ? st.empty
    : !shown.length ? 'No matches' : shown.length > 500 ? `500 of ${shown.length.toLocaleString()} shown (Export CSV saves all of them)` : '';
}
function paint() {
  rows = histRows(st.list);
  paintHead();
  paintBody();
  $('#clear').disabled = st.list.every(x => x.p);
  $('#imp').hidden = !st.canImport;
  $('#imp').disabled = st.busy;
  $('#title').textContent = document.title = st.title;
}
$('#csv').onclick = () => {
  const csv = histCsv(shown, [...cols, { k: 'pin', label: 'Pinned' }]);
  const a = el('a', { href: URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' })), download: `${st.title.replace(/[^\w.-]+/g, '-')}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
api.chist.onState(s => { st = s; if (!editing) paint(); }); // don't wipe an edit in progress
$('#imp').onclick = () => op('import');
$('#dock').onclick = () => op('dock');
$('#clear').onclick = () => { if (confirm('Clear the history list?\n\nEvery command that is not pinned is deleted. This cannot be undone.')) op('clear'); };
op('ready');
