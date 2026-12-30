/* global views, frames, popDocs, docHooks, onDocs, actDoc, $, el, show, showInFrame, shownId, saveTabs, pruneTabGroups, tabGroups, allTerms, dragReorder, frameTabIds */

// ---- server tabs in their own windows (manual.html: "Tabs in their own windows") ----
// Drag a server tab out of the window (or tab menu → Open in new window) and it gets a window of its own; drag tabs
// between windows to put them together. The new window is empty: this page draws into it, so the tab's connection,
// terminals and recordings carry on untouched (nothing reconnects).
// ponytail: undocked tabs are reopened in the main window on the next start; save the frames if that is ever wanted.

let frameNo = 0;

// The body classes and theme variables live on the main document: keep the other windows the same.
function styleFrame(doc) {
  doc.documentElement.dataset.theme = document.documentElement.dataset.theme || '';
  doc.documentElement.style.cssText = document.documentElement.style.cssText;
  doc.documentElement.style.removeProperty('--dock-r'); // the docked Log Console is only in the main window
  doc.documentElement.style.removeProperty('--dock-b');
  doc.body.className = document.body.className;
  doc.body.style.cssText = document.body.style.cssText;
}
const mirror = new MutationObserver(() => frames.forEach(f => styleFrame(f.doc)));
for (const node of [document.documentElement, document.body]) mirror.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });

const refitView = v => { for (const [term, refit] of allTerms) if (v.root.contains(term.element)) refit(); };

// With more than one window, each is named after its first tab: that tells them apart in the Dock menu / taskbar.
function retitle() {
  const title = ids => (frames.length && ids.length ? `EranTerm — ${views.get(ids[0])?.server.name}` : 'EranTerm');
  document.title = title([...$('#tabs').querySelectorAll('.tab[data-sid]')].map(t => t.dataset.sid));
  for (const f of frames) f.doc.title = title(frameTabIds(f));
}
const titles = new MutationObserver(retitle); // tabs added, closed, moved or reordered
titles.observe($('#tabs'), { childList: true });

function newFrame(x, y) {
  const win = window.open('', `srvwin${++frameNo}`, `width=1200,height=760,left=${Math.round(x)},top=${Math.round(y)},resizable=yes`);
  if (!win) return null;
  const doc = win.document;
  // ready: a terminal moved in before the styles would be fitted to a few columns, which wrecks its screen
  const ready = Promise.all([...document.querySelectorAll('link[rel="stylesheet"]')].map(({ href }) => new Promise(done => {
    doc.head.append(el('link', { rel: 'stylesheet', href, onload: done, onerror: done }));
  })));
  const strip = el('nav', { id: 'tabs' }), box = el('div', { id: 'views' });
  doc.body.append(...[...document.querySelectorAll('body > svg[width="0"]')].map(x => doc.importNode(x, true)), strip, box);
  const f = { win, doc, strip, box, ready, shown: null };
  styleFrame(doc);
  for (const [type, fn, opt] of docHooks) doc.addEventListener(type, fn, opt);
  popDocs.add(doc);
  frames.push(f);
  dragReorder(strip, '.tab', saveTabs);
  titles.observe(strip, { childList: true });
  win.addEventListener('resize', () => frameTabIds(f).forEach(sid => refitView(views.get(sid))));
  // Closing the window puts its tabs back in the main one; nothing disconnects.
  win.addEventListener('pagehide', () => {
    const ids = frameTabIds(f);
    dropFrame(f);
    for (const sid of ids) moveTab(sid, null);
  });
  return f;
}

function dropFrame(f) {
  const i = frames.indexOf(f);
  if (i < 0) return false;
  frames.splice(i, 1);
  popDocs.delete(f.doc);
  for (const node of f.doc.querySelectorAll('#toast, dialog')) { node.close?.(); document.body.append(node); }
  return true;
}

// After a tab left a window: show another one there, or close the empty window.
function tidyFrame(f) {
  const ids = frameTabIds(f);
  if (!ids.length) { if (dropFrame(f)) f.win.close(); } else if (!ids.includes(f.shown)) showInFrame(f, ids.at(-1));
}

// f: the window to move to (null = the main one). before: a tab there to put it in front of.
function moveTab(sid, f, before) {
  const v = views.get(sid), from = v?.frame || null;
  if (!v || from === f) return;
  const docked = [...$('#tabs').querySelectorAll('.tab[data-sid]')];
  const at = docked.indexOf(v.tabEl), next = docked[at + 1] || docked[at - 1];
  if (!from) delete tabGroups.of[sid]; // tab groups are a thing of the main window
  v.frame = f;
  v.tabEl.classList.remove('dragging');
  (f ? f.strip : $('#tabs')).insertBefore(v.tabEl, before?.isConnected ? before : f ? null : $('#treeTab'));
  (f ? f.box : $('#views')).append(v.root);
  for (const [term] of allTerms) if (v.root.contains(term.element)) term.open(term.element.parentElement); // xterm: attach to the new window
  if (from) tidyFrame(from); else if (shownId === sid) show(next?.dataset.sid || 'home', true);
  pruneTabGroups();
  saveTabs();
  if (f && v.hist?.open && !v.hist.undocked) v.histOp('undock'); // the docked History view only lives in the main window
  show(sid);
  (f ? f.win : window).requestAnimationFrame(() => { refitView(v); v.syncHist?.(); });
}

async function undockTab(sid, x = window.screenX + 60, y = window.screenY + 60) {
  const f = newFrame(x, y);
  if (!f) return;
  await f.ready;
  if (!frames.includes(f)) return; // closed meanwhile
  moveTab(sid, f);
  tidyFrame(f); // the tab was closed meanwhile: no empty window
}

// Drag: the window it is dropped on wins; dropped outside every window it gets a new one.
let tabDrag = null; // { sid, doc (dropped on), before }
onDocs('dragstart', e => {
  const tab = e.target.closest?.('.tab[data-sid]');
  if (!tab) return;
  tabDrag = { sid: tab.dataset.sid };
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', tab.textContent);
  tab.addEventListener('dragend', tabDragEnd, { once: true });
});
onDocs('drop', e => {
  if (!tabDrag) return;
  tabDrag.doc = e.currentTarget;
  tabDrag.before = e.target.closest?.('.tab[data-sid]');
});
function tabDragEnd(e) {
  const d = tabDrag;
  tabDrag = null;
  const v = d && views.get(d.sid);
  if (!v) return;
  const from = v.frame || null, src = from ? from.win : window;
  if (d.doc) {
    const to = frames.find(f => f.doc === d.doc) || null;
    if (to !== from) moveTab(d.sid, to, d.before);
    return;
  }
  const outside = e.screenX < src.screenX || e.screenX > src.screenX + src.outerWidth || e.screenY < src.screenY || e.screenY > src.screenY + src.outerHeight;
  if (!outside) return;
  if (from && frameTabIds(from).length === 1) src.moveTo(e.screenX - 100, e.screenY - 20); // already alone: just move its window
  else undockTab(d.sid, e.screenX - 100, e.screenY - 20);
}

// Dialogs, toasts and the clipboard follow the window being used.
const showModalHere = HTMLDialogElement.prototype.showModal;
HTMLDialogElement.prototype.showModal = function () {
  const doc = actDoc();
  if (this.ownerDocument !== doc) {
    const home = this.parentNode;
    doc.body.append(this);
    this.addEventListener('close', () => home.append(this), { once: true });
  }
  showModalHere.call(this);
};
for (const name of ['readText', 'writeText']) {
  const own = navigator.clipboard[name].bind(navigator.clipboard);
  navigator.clipboard[name] = (...a) => { const d = actDoc(); return d === document ? own(...a) : d.defaultView.navigator.clipboard[name](...a); };
}
