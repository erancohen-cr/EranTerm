// Undocked command History window. The terminal page owns the list and sends it here (chist:state); every change made
// here goes back as an op (chist:op) and returns as a new state.
const key = new URLSearchParams(location.search).get('key');
const $ = s => document.querySelector(s);
const op = (o, a) => api.chist.op(key, o, a);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null)); return e; };
const btn = (text, title, fn, cls = 'icon') => el('button', { type: 'button', className: cls, title, textContent: text, onclick: e => { e.stopPropagation(); fn(); } });
let st = { title: 'History', list: [], empty: '', canImport: false, busy: false }, editing = null;

const use = c => { navigator.clipboard.writeText(c).catch(() => {}); op('use', c); }; // copy here: this window has the focus
function row(x) {
  if (editing === x.c) {
    const inp = el('input', { value: x.c, spellcheck: false, title: 'Enter: save, Esc: cancel' });
    const done = save => { editing = null; if (save) op('edit', { from: x.c, to: inp.value }); paint(); };
    inp.onkeydown = e => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); };
    inp.onblur = () => editing === x.c && done(false);
    setTimeout(() => { inp.focus(); inp.select(); });
    return el('div', { className: 'row' }, inp);
  }
  return el('div', { className: 'row' + (x.p ? ' pinned' : '') },
    el('button', { type: 'button', className: 'cmd', title: `${x.c}\n${x.t ? new Date(x.t).toLocaleString() + '\n' : ''}Double-click: copy and paste to the terminal`,
      ondblclick: () => use(x.c), onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); use(x.c); } } }, el('code', { textContent: x.c })),
    btn('📌', x.p ? 'Unpin' : 'Pin to the top', () => op('pin', x.c), 'icon pin'),
    btn('✎', 'Edit', () => { editing = x.c; paint(); }),
    btn('×', 'Delete', () => op('del', x.c)));
}
function paint() {
  const f = $('#q').value.toLowerCase(), hit = st.list.filter(x => x.c.toLowerCase().includes(f));
  const top = [...hit.filter(x => x.p), ...hit.filter(x => !x.p)].slice(0, 500);
  $('#list').replaceChildren(...top.map(row));
  $('#clear').disabled = st.list.every(x => x.p);
  $('#imp').hidden = !st.canImport;
  $('#imp').disabled = st.busy;
  $('#note').textContent = st.busy ? 'Importing the shell history from the server…' : !st.list.length ? st.empty
    : !hit.length ? 'No matches' : hit.length > top.length ? `${top.length} of ${hit.length.toLocaleString()} shown` : '';
  $('#title').textContent = document.title = st.title;
}
api.chist.onState(s => { st = s; if (!editing) paint(); }); // don't wipe an edit in progress
$('#q').oninput = paint;
$('#q').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const first = $('#list code'); if (first) use(first.textContent); } };
$('#imp').onclick = () => op('import');
$('#dock').onclick = () => op('dock');
$('#clear').onclick = () => { if (confirm('Clear the history list?\n\nEvery command that is not pinned is deleted. This cannot be undone.')) op('clear'); };
op('ready');
