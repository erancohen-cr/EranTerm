/* global api, entityType */
// Log Console window. Log: main's log buffer, then live lines. Action Log: the audit trail (actions.jsonl).
// Everything is set as text, never HTML.
const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* not remembered */ } return null; };

// ---- per-server History mode (?server=<name>&host=<host>&sid=<id>&mode=dock|win): same page, only this server's entries ----
const Q = new URLSearchParams(location.search);
const SRV = Q.get('server'), HOST = Q.get('host'), SID = Q.get('sid'), MODE = Q.get('mode');
const mineText = t => { const x = String(t || '').toLowerCase(); return x.includes(SRV.toLowerCase()) || (!!HOST && x.includes(HOST.toLowerCase())); };
const mineLine = l => !SRV || mineText(l);
const mineAct = a => !SRV || mineText([a.target, a.detail].join(' '));

// ---- tabs ----
function tab(name) {
  $('#logPane').hidden = name !== 'log';
  $('#actPane').hidden = name !== 'acts';
  $('#tabLog').classList.toggle('active', name === 'log');
  $('#tabActs').classList.toggle('active', name === 'acts');
  store('consoleTab', name);
  if (name === 'acts') fitCols(); // a hidden table can't be measured
}
$('#tabLog').onclick = () => tab('log');
$('#tabActs').onclick = () => tab('acts');

// ---- Log ----
const out = $('#out');
let lines = [];
const levelOf = line => line.slice(25, 30).trim(); // "2026-11-17T10:00:00.000Z INFO  ..."
const visible = line => {
  const q = $('#q').value.toLowerCase();
  const lv = $('#lvl').value;
  return (!q || line.toLowerCase().includes(q)) && (!lv || new RegExp(`^(${lv})$`).test(levelOf(line)));
};
const row = line => el('div', { className: levelOf(line), textContent: line });
const follow = () => { if ($('#follow').checked) out.parentElement.scrollTop = out.parentElement.scrollHeight; };
const count = () => { $('#count').textContent = `${out.childElementCount} / ${lines.length} lines`; $('#nLog').textContent = lines.length; };
function render() {
  out.replaceChildren(...lines.filter(visible).map(row));
  count();
  follow();
}
api.log.onLine(line => {
  if (!mineLine(line)) return;
  lines.push(line);
  if (lines.length > 3000) lines.shift(); // same cap as main's buffer
  if (visible(line)) out.append(row(line));
  while (out.childElementCount > 3000) out.firstChild.remove();
  count();
  follow();
});
api.log.all().then(all => { lines = all.filter(mineLine); render(); });
$('#q').oninput = render;
$('#lvl').onchange = render;
$('#follow').onchange = follow;
$('#copy').onclick = () => navigator.clipboard.writeText(lines.filter(visible).join('\n'));
$('#clear').onclick = () => { api.log.clear(); lines = []; render(); };
$('#folder').onclick = () => api.log.openFolder();
const paintDebug = on => { $('#debug').checked = on; $('.dbg').classList.toggle('on', on); };
api.log.debug().then(paintDebug);
$('#debug').onchange = e => api.log.debug(e.target.checked).then(paintDebug);

// ---- Action Log (newest first) ----
let acts = [];
const cat = a => a.action.split('.')[0];
const kind = a => { const v = a.action.split('.')[1] || a.action; return ['create', 'modify', 'delete', 'run'].includes(v) ? v : ''; };
const fmt = iso => new Date(iso).toLocaleString();
const took = ms => (ms == null ? '' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
const aVisible = a => {
  const q = $('#aq').value.toLowerCase();
  return (!q || [a.action, entityType(a), a.target, a.detail, a.error].join(' ').toLowerCase().includes(q))
    && (!$('#acat').value || cat(a) === $('#acat').value) && (!$('#afail').checked || a.ok === false);
};
const aRow = a => el('tr', { className: a.ok === false ? 'failed' : '' },
  el('td', { className: 't', textContent: fmt(a.at) }),
  el('td', { className: 't', textContent: took(a.ms) }),
  el('td', {}, el('span', { className: 'act ' + kind(a), textContent: a.action })),
  el('td', { textContent: entityType(a) }),
  el('td', { textContent: a.target || '' }),
  el('td', { className: 'd', textContent: a.detail || '' }),
  el('td', { className: 'res ' + (a.ok === false ? 'fail' : 'ok'), textContent: a.ok === false ? `✕ ${a.error || 'failed'}` : '✓' }));
function aRender() {
  const cats = [...new Set(acts.map(cat))].sort();
  const cur = $('#acat').value;
  $('#acat').replaceChildren(el('option', { value: '', textContent: 'All actions' }), ...cats.map(c => el('option', { value: c, textContent: c })));
  $('#acat').value = cats.includes(cur) ? cur : '';
  const shown = acts.filter(aVisible).reverse();
  $('#arows').replaceChildren(...shown.map(aRow));
  $('#aempty').hidden = acts.length > 0;
  $('#acount').textContent = `${shown.length} / ${acts.length} actions`;
  const bad = acts.filter(a => a.ok === false).length;
  $('#nActs').textContent = bad ? `${acts.length} · ${bad} failed` : acts.length;
  $('#nActs').classList.toggle('bad', bad > 0);
  fitCols();
}

// ---- columns: sized to their content (Details gets the most) until one is dragged; then the widths are remembered ----
const table = $('#atable'), heads = [...table.tHead.rows[0].cells], DETAILS = 5, MIN_W = 40, MAX_W = 320;
const colEls = heads.map(() => el('col'));
table.querySelector('colgroup').append(...colEls);
let widths = null;
try { const w = JSON.parse(store('actCols')); if (w?.length === heads.length && w.every(n => n >= MIN_W)) widths = w; } catch { /* auto */ }
function applyCols(w) {
  w.forEach((n, i) => { colEls[i].style.width = `${n}px`; });
  table.style.width = `${w.reduce((s, n) => s + n, 0)}px`;
}
function fitCols() {
  if ($('#actPane').hidden) return;
  if (widths) return applyCols(widths);
  table.style.width = '';
  for (const c of colEls) c.style.width = '';
  table.classList.add('measure');
  const w = heads.map(th => Math.min(Math.ceil(th.getBoundingClientRect().width), MAX_W));
  table.classList.remove('measure');
  const others = w.filter((_, i) => i !== DETAILS);
  w[DETAILS] = Math.max(table.parentElement.clientWidth - others.reduce((s, n) => s + n, 0), Math.max(...others) + 40);
  applyCols(w);
}
heads.forEach((th, i) => {
  const grip = el('span', { className: 'rz', title: 'Drag to resize' });
  th.append(grip);
  grip.onpointerdown = down => {
    down.preventDefault();
    grip.setPointerCapture(down.pointerId);
    const start = heads.map(h => h.getBoundingClientRect().width);
    grip.onpointermove = e => {
      widths = [...start];
      widths[i] = Math.max(MIN_W, Math.round(start[i] + e.clientX - down.clientX));
      applyCols(widths);
    };
    grip.onlostpointercapture = () => { grip.onpointermove = null; if (widths) store('actCols', JSON.stringify(widths)); };
  };
});
window.addEventListener('resize', fitCols);
$('#areset').onclick = () => {
  widths = null;
  store('actCols', '');
  $('#aq').value = $('#acat').value = '';
  $('#afail').checked = false;
  aRender();
};
tab(store('consoleTab') || 'log');
const aLoad = () => api.actions.all().then(all => { acts = all.filter(mineAct); aRender(); });
aLoad();
api.actions.onCleared(aLoad); // cleared or pruned (Settings → Action Log)
api.actions.onAction(a => { if (!mineAct(a)) return; acts.push(a); if (acts.length > 5000) acts.shift(); aRender(); });
$('#aq').oninput = aRender;
$('#acat').onchange = aRender;
$('#afail').onchange = aRender;
const csv = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
const aCsv = () => ['time,took_ms,action,type,target,details,result',
  ...acts.filter(aVisible).reverse().map(a => [a.at, a.ms, a.action, entityType(a), a.target, a.detail, a.ok === false ? `failed: ${a.error}` : 'ok'].map(csv).join(','))].join('\n');
$('#adl').onclick = () => api.actions.download(aCsv());
$('#aclear').onclick = () => { if (confirm('Delete every Action Log entry? This cannot be undone.')) api.actions.clear(); };
$('#acopy').onclick = () => navigator.clipboard.writeText(aCsv());

// ---- docking ----
if (SRV) { // server History: docked inside the server page, or its own window
  document.title = `History · ${SRV}`;
  $('#clear').hidden = $('#folder').hidden = $('#debug').closest('label').hidden = true; // those act on the whole app
  document.querySelector('.dock [data-dock="right"]').hidden = true;
  $('#tabLog').firstChild.textContent = '▤ Log ';
  for (const b of document.querySelectorAll('.dock [data-dock]')) {
    b.classList.toggle('on', (b.dataset.dock === 'undocked') === (MODE === 'win'));
    b.onclick = () => api.hist.request(SID, b.dataset.dock === 'undocked' ? 'undock' : 'dock');
  }
  $('#dockClose').hidden = MODE === 'win';
  $('#dockClose').onclick = () => api.hist.request(SID, 'close');
} else {
  api.log.dockMode().then(m => {
    for (const b of document.querySelectorAll('.dock [data-dock]')) b.classList.toggle('on', b.dataset.dock === m);
    $('#dockClose').hidden = m === 'undocked'; // a window has its own close button
  });
  for (const b of document.querySelectorAll('.dock [data-dock]')) b.onclick = () => api.log.dock(b.dataset.dock);
  $('#dockClose').onclick = () => api.log.close();
}
