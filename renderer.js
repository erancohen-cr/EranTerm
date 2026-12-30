/* global api, Terminal, FitAddon, shq, logLevel, parseLogTime, logRowVisible, fileKind, parseVars, varsText, fillVars, scriptKeys */

// Outline file-manager icons (stroke only, 1em, colored via CSS by kind).
const FILE_ICONS = {
  dir: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  exec: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M7 10l3 2-3 2 M12 15h5',
  text: 'M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M14 3v4h4 M8 12h8 M8 15h8 M8 18h5',
  archive: 'M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M14 3v4h4 M10 5h2 M10 8h2 M10 11h2 M9 14h4v4H9z',
  image: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M8.5 10.5a1.5 1.5 0 1 0 0-.01 M21 15l-5-5-9 9',
  link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1 M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
  file: 'M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M14 3v4h4',
};
const KIND_TITLE = { dir: 'Folder', exec: 'Executable / script', text: 'Text file', archive: 'Archive', image: 'Image', link: 'Symbolic link', file: 'File' };
function fileIcon(kind) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ficon k-' + kind);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', FILE_ICONS[kind] || FILE_ICONS.file);
  const title = document.createElementNS(NS, 'title');
  title.textContent = KIND_TITLE[kind] || 'File';
  svg.append(title, path);
  return svg;
}
// Server tabs can live in windows of their own (tabwin.js): lookups and page-wide listeners cover those too.
const frames = []; // { win, doc, strip, box, shown }
const popDocs = new Set(), docHooks = [];
const onDocs = (type, fn, opt) => { docHooks.push([type, fn, opt]); document.addEventListener(type, fn, opt); };
const actDoc = () => [...popDocs].find(d => d.hasFocus()) || document; // the window being used
const $ = s => document.querySelector(s) || [...popDocs].map(d => d.querySelector(s)).find(Boolean) || null;
const $$ = s => [document, ...popDocs].flatMap(d => [...d.querySelectorAll(s)]);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null && k !== ''));
  return e;
};
// people icon (same SVG as the page's Add group button) for "add group" buttons
const foldBtn = (from, title, fn) => { const b = el('button', { className: 'icon', title, onclick: e => { e.stopPropagation(); fn(); } }); b.append($(from + ' svg').cloneNode(true)); return b; };
const addGroupBtn = (title, fn) => { const b = el('button', { className: 'icon', title, onclick: e => { e.stopPropagation(); fn(); } }); b.append($('#envsNewGroup svg').cloneNode(true)); return b; };
const iconBtn = (text, title, fn, cls = 'icon') =>
  el('button', { className: cls, title, textContent: text, onclick: e => { e.stopPropagation(); fn(); } });
// Servers with a FreeRDP window open: their Desktop button is greyed out until it closes.
let rdpActive = new Set();
const rdpBusy = id => rdpActive.has(id);
const deskBtn = (btn, id) => {
  btn.dataset.rdp = id;
  btn.dataset.tip = btn.title;
  paintRdpBtn(btn);
  return btn;
};
// Open session: greyed look, but a click brings the FreeRDP window to the front.
function paintRdpBtn(btn) {
  const busy = rdpBusy(btn.dataset.rdp);
  btn.classList.toggle('live', busy);
  btn.title = busy ? 'Remote Desktop is open in FreeRDP. Click to show it.' : btn.dataset.tip;
}
api.rdp.onActive(ids => { rdpActive = new Set(ids); $$('button[data-rdp]').forEach(paintRdpBtn); });
api.rdp.active().then(ids => { rdpActive = new Set(ids); $$('button[data-rdp]').forEach(paintRdpBtn); });
const cleanErr = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---- Google account / team: shared helpers (Settings → Account / Team; also used by deployments.js) ----
let acctInfo = { signedIn: false, role: 'none', team: null };
const loadAcct = async () => { try { acctInfo = await api.account.get(); } catch { /* keep the last known state */ } paintAcct(); devFlags(); return acctInfo; };
const teamAdmin = () => ['owner', 'admin'].includes(acctInfo.role);
const canEdit = x => !x?.team || teamAdmin(); // team items: admins only
const teamBadge = x => (x?.team ? el('span', { className: 'team-badge', textContent: 'Team', title: 'Shared with your team' }) : null);
// Team item → "Copy to personal"; your own item (team admins only) → "Publish to team". after() reloads the list.
function teamBtns(kind, x, after, mk = iconBtn) {
  if (x.team) {
    return [mk('⧉', 'Copy to personal: your own editable copy', async () => {
      try { toast(`Copied to your items: ${await api.team.copyToPersonal(kind, x.id)}`); after(); } catch (e) { toast(cleanErr(e), true); }
    })];
  }
  if (!teamAdmin()) return [];
  return [mk('⇪', 'Publish to team: moves it to the team workspace', async () => {
    if (!confirm(`Publish "${x.name}" to the team?\n\nEveryone on the team will see and use it; only team admins can change it. Passwords stay on this computer.`)) return;
    try { await api.team.publish(kind, x.id); toast(`"${x.name}" is now a team item`); after(); } catch (e) { toast(cleanErr(e), true); }
  })];
}
const ago = t => {
  if (!t) return '—';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString();
};
const basename = p => p.replace(/\/+$/, '').split('/').pop() || '/';
// Log source names: Windows paths use backslashes; "eventlog:System" is a Windows Event Log.
const isEventLogSrc = p => /^eventlog:/i.test(p);
const srcName = p => (isEventLogSrc(p) ? p.replace(/^eventlog:/i, '') : p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p);
const dirname = p => p.replace(/\/[^/]*\/?$/, '') || '/';

let toastTimer;
// links: [{ label, fn }] shown as clickable links after the message (the toast stays up longer).
function toast(msg, isErr = false, links = []) {
  const t = $('#toast'), doc = actDoc();
  if (t.ownerDocument !== doc) doc.body.append(t);
  t.replaceChildren(msg, ...links.map(l => el('a', { href: '#', className: 'tlink', textContent: l.label,
    onclick: ev => { ev.preventDefault(); Promise.resolve(l.fn()).catch(err => toast(cleanErr(err), true)); } })));
  t.className = isErr ? 'err' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), links.length ? 10000 : isErr ? 6000 : 3000);
}

// Electron has no window.prompt(); tiny dialog instead.
let updState = { phase: 'idle' }; // also asked about on quit
// Footer, right side: this version and the update status; clicking it (or Help → Check for Updates…) opens the window.
{
  api.settings.get().then(s => { $('#ftVer').textContent = `v${s.version}`; });
  const dlg = $('#updDlg'), main = $('#updMain'), stop = $('#updCancel');
  const mb = n => `${(n / 1048576).toFixed(1)} MB`;
  // phase -> footer text, window headline, next steps, step reached (1 check, 2 download, 3 install), buttons
  const VIEW = {
    idle: () => ({ head: 'Not checked yet in this session.', main: ['Check now', 'check'] }),
    dev: () => ({ head: 'Updates work only in the installed app.', help: 'This is a development build.' }),
    checking: () => ({ foot: 'Checking for updates…', head: 'Checking for a newer version…', step: 1 }),
    current: () => ({ head: 'You are up to date.', main: ['Check again', 'check'] }),
    available: u => ({ foot: `v${u.version} available`, head: `Version ${u.version} is available.`, step: 2, main: [u.inApp ? 'Update' : 'Download', 'download'],
      help: u.inApp ? 'Press Update: EranTerm downloads it, then you choose when to restart the application.'
        : 'Press Download to open the release page, get the new .dmg, quit EranTerm and drag it into Applications.' }),
    downloading: u => ({ foot: `Downloading v${u.version}: ${u.percent}%`, head: `Downloading version ${u.version}: ${u.percent}%`, step: 2, stop: 'Cancel download',
      help: 'You can close this window and keep working; the download continues in the background. When it finishes, you choose when to restart the application.' }),
    ready: u => ({ foot: `v${u.version} ready to install`, head: `Version ${u.version} is downloaded and ready.`, step: 3, main: ['Restart Application', 'install'], stop: "Don't install on quit",
      help: 'Press Restart Application to install (only EranTerm restarts, not your computer; open sessions close), or keep working: it installs when you quit.' }),
    deferred: u => ({ foot: `v${u.version} not installed`, head: `Version ${u.version} is downloaded but will not install on quit.`, step: 3, main: ['Restart Application', 'install'],
      help: 'Press Restart Application whenever you want to install it.' }),
    cancelled: u => ({ foot: 'Update cancelled', head: `The download of version ${u.version} was cancelled.`, main: ['Download again', 'download'],
      help: 'Automatic checks will not download it again until you restart EranTerm.' }),
    error: u => ({ foot: 'Update failed', head: u.version ? `The download of version ${u.version} failed.` : 'Could not check for updates.',
      main: u.version ? ['Try again', 'download'] : ['Check again', 'check'], help: u.error }),
  };
  const paint = u => {
    updState = u;
    const v = VIEW[u.phase](u);
    // A running download always shows; other notices follow Settings → Updates → Application footer.
    $('#ftUpd').hidden = !v.foot || (!u.footer && u.phase !== 'downloading');
    $('#ftUpd').textContent = v.foot || '';
    $('#updHead').textContent = v.head;
    $('#updNow').textContent = `Installed version: ${u.current}`;
    $('#updBar').hidden = $('#updSize').hidden = u.phase !== 'downloading';
    $('#updBar').value = u.percent || 0;
    $('#updSize').textContent = u.total ? `${mb(u.transferred)} of ${mb(u.total)} · ${mb(u.speed)}/s` : 'Starting…';
    $('#updSteps').hidden = !v.step;
    [...$('#updSteps').children].forEach((li, i) => { li.className = i + 1 < v.step ? 'done' : i + 1 === v.step ? 'now' : ''; });
    $('#updHelp').textContent = v.help || '';
    stop.hidden = !v.stop;
    stop.textContent = v.stop || '';
    main.hidden = !v.main;
    if (v.main) { main.textContent = v.main[0]; main.onclick = () => api.update[v.main[1]](); }
  };
  const open = () => { api.update.get().then(paint); if (!dlg.open) dlg.showModal(); };
  api.update.get().then(paint);
  api.update.onState(paint);
  api.update.onOpen(open);
  stop.onclick = () => api.update.cancel();
  $('#ftUpd').onclick = open;
}

// What's new: the splash on the first open after an upgrade, and Help → Version (same list).
async function showNotes(start) {
  const n = await api.notes.get(start);
  const dlg = $('#notesDlg');
  if ((start && !n.splash) || dlg.open) return;
  $('#notesTitle').textContent = start ? `What's new in EranTerm ${n.version}` : `EranTerm ${n.current}`;
  $('#notesSub').textContent = !start ? n.runtime : n.splash.from ? `You upgraded from ${n.splash.from}` : '';
  $('#notesSub').hidden = !$('#notesSub').textContent;
  $('#notesHead').hidden = start;
  $('#notesHead').textContent = n.version === n.current ? "What's new in this version" : `What's new in ${n.version}`;
  $('#notesList').replaceChildren(...n.items.map(i => el('div', { className: 'note' },
    el('span', { className: 'ni', textContent: i.icon }),
    el('div', {}, el('b', { textContent: i.title }), i.isNew ? el('span', { className: 'new', textContent: 'New' }) : '',
      el('p', { textContent: i.text })))));
  $('#notesLeft').textContent = start ? 'User manual' : 'Check for Updates…';
  $('#notesLeft').onclick = () => (start ? api.help.manual('') : api.update.check());
  $('#notesOk').textContent = start ? 'Got it' : 'OK';
  dlg.showModal();
}
api.notes.onOpen(() => showNotes(false));
showNotes(true);

// Less mode: a how-to the first times (until "Don't show me again"); everything is also in the manual.
function showLessHelp(done) {
  try { if (localStorage.getItem('lessHelp') === 'off') return; } catch { /* shown */ }
  const dlg = $('#lessDlg');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'never') try { localStorage.setItem('lessHelp', 'off'); } catch { /* shown again next time */ }
    done?.();
  }, { once: true });
}
$('#lessManual').onclick = e => { e.preventDefault(); api.help.manual('logs'); };

function askName(title, value = '') {
  const dlg = $('#nameDlg');
  $('#nameTitle').textContent = title;
  $('#nameForm').reset();
  $('#nameForm').elements.name.value = value;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => dlg.addEventListener('close', () =>
    resolve(dlg.returnValue === 'ok' ? $('#nameForm').elements.name.value.trim() : ''), { once: true }));
}

// Dropping a file outside a drop zone must not navigate the window away.
onDocs('dragover', e => e.preventDefault());
onDocs('drop', e => e.preventDefault());

// ================= top tabs =================
const views = new Map(); // serverId -> server view
let deploys; // home Deployments panel, built on first visit
let apps; // home Applications panel, built on first visit
let vmPanel; // home vCenter panel, built on first visit

let shownId = 'home';
function show(id, keep = false) { // keep: going back to the page we were on, so its collapsed tab group stays collapsed
  const f = views.get(id)?.frame;
  if (f) return showInFrame(f, id);
  shownId = id;
  if (!keep) unfoldTabGroup(id);
  $('#home').hidden = id !== 'home';
  $('#homeTab').classList.toggle('active', id === 'home');
  for (const [sid, v] of views) {
    if (v.frame) continue;
    v.root.hidden = sid !== id;
    v.tabEl.classList.toggle('active', sid === id);
  }
  paintTabGroups();
  if (id === 'home') refreshServers();
  else views.get(id)?.onShow();
}
$('#homeTab').onclick = () => show('home');
function showInFrame(f, id) {
  f.shown = id;
  for (const [sid, v] of views) {
    if (v.frame !== f) continue;
    v.root.hidden = sid !== id;
    v.tabEl.classList.toggle('active', sid === id);
  }
  views.get(id).onShow?.();
  f.win.focus();
}
const frameTabIds = f => [...f.strip.querySelectorAll('.tab[data-sid]')].map(t => t.dataset.sid);
// The server on screen in the window of this document.
const curId = doc => (doc === document ? shownId : frames.find(f => f.doc === doc)?.shown);
api.hist.onRequest((sid, op) => views.get(sid)?.histOp?.(op)); // History page asked to dock / undock / close

// ================= keyboard shortcuts (Settings → Keyboard) =================
// Combos are strings like "Ctrl+Shift+Tab"; "#" in goTab stands for any digit 1-9. Overrides live in localStorage.
const IS_MAC = /Mac/i.test(navigator.platform);
const IS_WIN = /Win/i.test(navigator.platform);
const SHORTCUTS = [
  { id: 'find', label: 'Search in the terminal', def: IS_MAC ? 'Cmd+F' : 'Ctrl+F' },
  { id: 'nextTab', label: 'Next tab', note: 'Terminal sessions when a terminal has focus, otherwise the server tabs', def: 'Ctrl+Tab' },
  { id: 'prevTab', label: 'Previous tab', note: 'Same rule as Next tab', def: 'Ctrl+Shift+Tab' },
  { id: 'goTab', label: 'Go to tab number', note: 'Tab 1 is the left-most; a number past the last tab goes to the last one', def: IS_MAC ? 'Cmd+#' : 'Alt+#', digit: true },
  { id: 'openTree', label: 'Open servers tree', note: 'Floating servers tree: on a server tab it opens at that server, elsewhere where you left it', def: IS_MAC ? 'Cmd+N' : 'Ctrl+N' },
  { id: 'pasteCode', label: 'Paste as a code block', note: 'In a terminal: pastes the clipboard wrapped in ``` lines', def: IS_MAC ? 'Shift+Cmd+V' : 'Ctrl+Alt+V' },
  { id: 'killLine', label: 'Delete the current line', note: 'In a terminal: clears what is typed at the prompt', def: IS_MAC ? 'Cmd+Backspace' : 'Ctrl+Backspace' },
];
const scSaved = () => { try { return JSON.parse(localStorage.getItem('shortcuts')) || {}; } catch { return {}; } };
const scCombo = id => scSaved()[id] || SHORTCUTS.find(x => x.id === id).def;
function scSet(id, combo) {
  const m = scSaved();
  if (combo && combo !== SHORTCUTS.find(x => x.id === id).def) m[id] = combo; else delete m[id];
  try { localStorage.setItem('shortcuts', JSON.stringify(m)); } catch { /* not remembered */ }
}
// "Ctrl+Shift+Tab" for a keydown ('' for a lone modifier). Letters/digits come from e.code so Alt/Option doesn't change them.
function comboOf(e) {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return '';
  const k = /^Key./.test(e.code) ? e.code.slice(3) : /^Digit./.test(e.code) ? e.code.slice(5) : e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Cmd', k].filter(Boolean).join('+');
}
let scRecording = false; // Settings is capturing a new combo: don't run shortcuts meanwhile

// Next / previous / numbered tab. Context follows focus: inside a server's Terminal panel it moves between
// terminal sessions, anywhere else between the top tabs (Home, then servers, left to right).
let topNav = false; // tab shortcuts last moved the server tabs: stay on them even though arriving on a server focuses its terminal
function goTab(step, n, doc) {
  const v = views.get(curId(doc));
  const inTerm = !topNav && v?.sess && doc.activeElement?.closest('.panel.term') && v.sess.list().length > 0;
  const items = inTerm ? v.sess.list() : [...doc.querySelectorAll('#tabs > .tab')].filter(t => !t.hidden || (!n && t.classList.contains('active'))); // tabs in a collapsed group are skipped
  const at = inTerm ? items.indexOf(v.sess.cur()) : items.findIndex(t => t.classList.contains('active'));
  const to = n ? Math.min(n, items.length) - 1 : (at + step + items.length) % items.length;
  if (!items[to] || to === at) return;
  if (inTerm) v.sess.go(items[to]); else { topNav = true; items[to].click(); }
}
onDocs('mousedown', e => { if (e.target.closest?.('.panel.term')) topNav = false; }, true); // clicking into a terminal
onDocs('keydown', e => {
  const doc = e.currentTarget;
  if (scRecording || e.isComposing) return;
  const c = comboOf(e);
  if (!c) return;
  const hit = id => scCombo(id) === c;
  const num = /^\d$/.test(c.slice(-1)) && c.slice(-1) !== '0' ? scCombo('goTab') === c.slice(0, -1) + '#' : false;
  if (hit('find')) {
    const v = views.get(curId(doc));
    if (!v?.focusSearch || (v.panel !== 'term' && !doc.activeElement?.closest('.panel.term'))) return; // Logs + split terminal: only when the terminal has focus
    v.focusSearch();
  } else if (hit('nextTab')) goTab(1, 0, doc);
  else if (hit('prevTab')) goTab(-1, 0, doc);
  else if (num) goTab(0, Number(c.slice(-1)), doc);
  else if (hit('openTree')) { window.focus(); toggleTreePop(); }
  else if (hit('pasteCode')) {
    const term = [...allTerms.keys()].find(t => t.element?.contains(doc.activeElement));
    if (!term) return;
    pasteAsScript(term);
  }
  else if (hit('killLine')) {
    const term = [...allTerms.keys()].find(t => t.element?.contains(doc.activeElement));
    if (!term) return;
    term.input('\x05\x15'); // Ctrl-E then Ctrl-U: end of line, then kill to its start (bash and zsh); goes through onData, so Broadcast gets it too
  }
  else { if (e.target.closest?.('.panel.term')) topNav = false; return; } // typing in a terminal: session tabs again
  e.preventDefault(); e.stopPropagation(); // also keeps xterm from sending the keys to the shell
}, true);

// Server tab + page header follow the server's group (name chip, gentle color). Re-run when groups change.
function paintTabs() {
  for (const [sid, v] of views) {
    const s = servers.find(x => x.id === sid), g = s?.group || '', e = s && envById(envOfServer(s));
    tintGroup(v.tabEl, g);
    v.tabEl.title = [e && `Environment: ${envIcon(e)} ${e.name}`, g && `Group: ${groupText(s)}`].filter(Boolean).join(' · ');
    const chip = v.root.querySelector('.sgroup');
    chip.textContent = [e && `${envIcon(e)} ${e.name}`, g && `▣ ${groupText(s)}`].filter(Boolean).join('  ›  ');
    chip.hidden = !e;
    tintGroup(chip, g);
  }
}

// Drag tabs (items matching sel, marked draggable) to reorder them inside box.
function dragReorder(box, sel, done) {
  let drag = null;
  box.addEventListener('dragstart', e => {
    drag = e.target.closest?.(sel);
    if (!drag || drag.parentElement !== box) { drag = null; return; }
    e.dataTransfer.effectAllowed = 'move';
    drag.classList.add('dragging');
  });
  box.addEventListener('dragover', e => {
    const over = e.target.closest?.(sel);
    if (!drag || !over || over === drag || over.parentElement !== box) return;
    e.preventDefault();
    const r = over.getBoundingClientRect();
    over[e.clientX < r.left + r.width / 2 ? 'before' : 'after'](drag);
  });
  box.addEventListener('dragend', () => { if (!drag) return; drag.classList.remove('dragging'); drag = null; done?.(); });
}

// ---- tab groups (as in Chrome): a colored chip in front of its tabs; a click collapses them into the chip ----
// list: [{ id, name, color, folded }], of: { <server id>: <group id> }. Kept with the open tabs; a group lives while it has tabs.
let tabGroups = { list: [], of: {} };
try { const g = JSON.parse(localStorage.getItem('tabGroups')); if (Array.isArray(g?.list) && g.of) tabGroups = { list: g.list, of: g.of }; } catch { /* no groups */ }
const saveTabGroups = () => { try { localStorage.setItem('tabGroups', JSON.stringify(tabGroups)); } catch { /* not remembered */ } };
const tabGroupOf = sid => tabGroups.list.find(g => g.id === tabGroups.of[sid]);
const tabGroupIds = g => tabIds().filter(sid => tabGroups.of[sid] === g.id);
const tabChips = new Map(); // group id -> chip element
// Puts every group's chip and tabs next to each other (moves only what is out of place) and repaints.
function layoutTabGroups() {
  for (const [id, chip] of tabChips) if (!tabGroups.list.some(g => g.id === id)) { chip.remove(); tabChips.delete(id); }
  for (const g of tabGroups.list) {
    const tabs = tabGroupIds(g).map(sid => views.get(sid).tabEl);
    let chip = tabChips.get(g.id);
    if (!tabs.length) { chip?.remove(); continue; }
    if (!chip) {
      chip = el('button', { className: 'tgchip', draggable: true, onclick: () => foldTabGroup(g, !g.folded) }, el('span', { className: 'tgname' }), el('span', { className: 'tgcount' }));
      chip.dataset.tg = g.id;
      chip.oncontextmenu = e => { e.preventDefault(); tabGroupMenu(g); };
      tabChips.set(g.id, chip);
    }
    if (chip.nextElementSibling !== tabs[0]) tabs[0].before(chip);
    let prev = chip;
    for (const t of tabs) { if (prev.nextElementSibling !== t) prev.after(t); prev = t; }
  }
  paintTabGroups();
}
function paintTabGroups() {
  for (const [sid, v] of views) {
    const g = tabGroupOf(sid);
    v.tabEl.hidden = !!g?.folded;
    v.tabEl.classList.toggle('tg', !!g);
    if (g) v.tabEl.style.setProperty('--tg', g.color);
  }
  for (const g of tabGroups.list) {
    const chip = tabChips.get(g.id), vs = tabGroupIds(g).map(sid => views.get(sid));
    if (!chip) continue;
    const bad = vs.filter(v => v.failed).length, rec = vs.some(v => v.tabEl.classList.contains('rec'));
    chip.style.setProperty('--tg', g.color);
    chip.querySelector('.tgname').textContent = (g.folded && rec ? '⏺ ' : '') + g.name;
    chip.querySelector('.tgcount').textContent = g.folded ? vs.length : '';
    chip.classList.toggle('folded', !!g.folded);
    chip.classList.toggle('active', !!g.folded && tabGroups.of[shownId] === g.id); // the page on screen is inside
    chip.classList.toggle('bad', !!g.folded && bad > 0);
    chip.setAttribute('aria-expanded', String(!g.folded));
    chip.title = `${g.name}: ${vs.length} tab${vs.length === 1 ? '' : 's'}${bad ? `, ${bad} not connected` : ''}\nClick to ${g.folded ? 'expand' : 'collapse'}, right-click for more` + (g.folded ? '\n\n' + vs.map(v => v.server.name).join('\n') : '');
  }
}
function foldTabGroup(g, on) { g.folded = on; saveTabGroups(); paintTabGroups(); }
function unfoldTabGroup(sid) { const g = tabGroupOf(sid); if (g?.folded) foldTabGroup(g, false); }
// Groups left without open tabs are gone, and so is the membership of closed tabs.
function pruneTabGroups() {
  const open = new Set(tabIds());
  for (const sid of Object.keys(tabGroups.of)) if (!open.has(sid)) delete tabGroups.of[sid];
  const used = new Set(Object.values(tabGroups.of));
  tabGroups.list = tabGroups.list.filter(g => used.has(g.id));
  layoutTabGroups();
  saveTabGroups();
}
function setTabGroup(ids, g) { // g: a group, or null to take the tabs out
  for (const sid of [...ids].reverse()) { // last first: tabs taken out together keep their order
    const old = tabGroupOf(sid), tab = views.get(sid)?.tabEl;
    if (g) tabGroups.of[sid] = g.id; else delete tabGroups.of[sid];
    if (old && old !== g && tab) { const rest = tabGroupIds(old); if (rest.length) views.get(rest.at(-1)).tabEl.after(tab); } // out of the old group's row, right behind it
  }
  pruneTabGroups();
  saveTabs();
}
// A random palette color no other tab group has (the two grays aside); all taken: any of them.
function tabGroupColor() {
  const all = GROUP_PALETTE.filter(c => hexToHsv(c)[1] > 0.1), free = all.filter(c => !tabGroups.list.some(g => g.color === c));
  const from = free.length ? free : all;
  return from[Math.floor(Math.random() * from.length)];
}
// New group: name, color and which servers are in it; the ones without a tab get connected. list: the servers to choose from.
async function newTabGroup({ name = '', color = '', list, ticked }) {
  const g = { id: crypto.randomUUID(), name, color: color || tabGroupColor(), folded: true };
  const okBtn = $('#actDlg .actOk');
  const nameEl = el('input', { value: name, placeholder: 'Group name', maxLength: 40, spellcheck: false,
    onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); okBtn.click(); } } }); // Enter would press Cancel, the form's first button
  const boxes = list.map(s => ({ s, box: el('input', { type: 'checkbox', checked: ticked(s), onchange: () => sync() }) }));
  const picked = () => boxes.filter(b => b.box.checked).map(b => b.s);
  const sync = () => {
    const n = picked(), closed = n.filter(s => !views.has(s.id)).length;
    okBtn.disabled = !n.length;
    okBtn.textContent = closed ? `Create and connect ${closed}` : 'Create group';
  };
  const pick = (label, f) => el('button', { type: 'button', className: 'linkbtn', textContent: label, onclick: () => { for (const b of boxes) b.box.checked = f(b.s); sync(); } });
  const anyClosed = list.some(s => !views.has(s.id)), anyOpen = list.some(s => views.has(s.id));
  const done = ask({ title: 'New tab group', ok: 'Create group', body: [
    el('div', { className: 'tgform' }, nameEl, colorPicker(g.color, c => { if (c) g.color = c; })),
    el('div', { className: 'tgpick' }, pick('All', () => true), pick('None', () => false), ...(anyClosed && anyOpen ? [pick('Only open tabs', s => views.has(s.id))] : [])),
    el('div', { className: 'tglist' }, ...boxes.map(({ s, box }) => {
      const old = tabGroupOf(s.id);
      return el('label', {}, box, el('span', { textContent: s.name }), el('small', { textContent: !views.has(s.id) ? 'not open' : old ? `now in ${old.name}` : 'open' }));
    })) ] });
  sync();
  nameEl.select(); nameEl.focus();
  if (!(await done)) return;
  const chosen = picked();
  if (!chosen.length) return;
  g.name = nameEl.value.trim() || 'Group';
  const cur = shownId;
  for (const s of chosen) if (!views.has(s.id)) openServer(s); // adds the tab synchronously, then connects
  show(cur, true);
  tabGroups.list.push(g);
  setTabGroup(chosen.map(s => s.id), g);
  arrangeTabs(s => tabGroupOf(s.id) === g);
}
const newTabGroupFromTabs = sid => newTabGroup({ list: tabIds().map(id => servers.find(s => s.id === id) || views.get(id).server), ticked: s => (sid ? s.id === sid : !tabGroupOf(s.id)) });
const serversOfEnv = e => arrangeServers(servers.filter(s => envOfServer(s) === e.id).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })));
const newTabGroupFromEnv = e => newTabGroup({ name: e.name, color: e.color, list: serversOfEnv(e), ticked: () => true });
async function editTabGroup(g) {
  let color = g.color;
  const nameEl = el('input', { value: g.name, maxLength: 40, spellcheck: false, onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); $('#actDlg .actOk').click(); } } });
  const done = ask({ title: 'Edit tab group', ok: 'Save', body: el('div', { className: 'tgform' }, nameEl, colorPicker(color, c => { if (c) color = c; })) });
  nameEl.select(); nameEl.focus();
  if (!(await done)) return;
  g.name = nameEl.value.trim() || g.name;
  g.color = color;
  saveTabGroups(); paintTabGroups();
}
async function tabGroupMenu(g) {
  const ids = tabGroupIds(g), bad = ids.filter(sid => views.get(sid).failed);
  ({
    fold: () => foldTabGroup(g, !g.folded),
    edit: () => editTabGroup(g),
    reconnect: () => bad.forEach(reconnect),
    ungroup: () => setTabGroup(ids, null),
    close: () => closeTabs(ids),
  })[await api.menu(menuOrder([
    { id: 'fold', label: g.folded ? 'Expand' : 'Collapse' },
    { id: 'edit', label: 'Edit name and color…' },
    { sep: true },
    { id: 'reconnect', label: `Reconnect failed${bad.length ? ` (${bad.length})` : ''}`, enabled: !!bad.length },
    { sep: true },
    { id: 'ungroup', label: 'Ungroup (keep the tabs)' },
    { id: 'close', label: `Close group (${ids.length} tab${ids.length === 1 ? '' : 's'})` },
  ]))]?.();
}
$('#groupTab').onclick = async () => {
  const list = featureOn('envs') ? envs.list.filter(e => serversOfEnv(e).length) : [];
  const pick = await api.menu([
    { id: 'tabs', label: 'New tab group from open tabs…', enabled: tabIds().length > 0 },
    ...(list.length ? [{ sep: true }, { id: 'h', label: 'New tab group from environment:', enabled: false }] : []),
    ...list.map(e => ({ id: 'env:' + e.id, label: `${envIcon(e)} ${e.name} (${serversOfEnv(e).length})` })),
  ]);
  if (pick === 'tabs') newTabGroupFromTabs();
  else if (pick?.startsWith('env:')) newTabGroupFromEnv(envById(pick.slice(4)));
};
// Drag a tab (Home stays first): next to a grouped tab it joins that group, elsewhere it leaves its own. Drag a chip: the whole group moves.
{
  const box = $('#tabs');
  let drag = null, to; // to: group id the dragged tab lands in ('' = none, undefined = not moved)
  box.addEventListener('dragstart', e => {
    drag = e.target.closest?.('.tab[data-sid], .tgchip');
    to = undefined;
    if (!drag) return;
    e.dataTransfer.effectAllowed = 'move';
    drag.classList.add('dragging');
  });
  box.addEventListener('dragover', e => {
    const over = drag && e.target.closest?.('.tab[data-sid], .tgchip, #treeTab, #groupTab');
    if (!over || over === drag) return;
    e.preventDefault();
    const r = over.getBoundingClientRect(), left = e.clientX < r.left + r.width / 2;
    const gid = over.dataset.tg || tabGroups.of[over.dataset.sid] || '';
    const group = g => [tabChips.get(g), ...tabGroupIds({ id: g }).map(sid => views.get(sid).tabEl)];
    if (drag.dataset.tg) {
      if (gid === drag.dataset.tg) return;
      const mine = group(drag.dataset.tg), unit = gid ? group(gid) : [over];
      if (over.id) $('#treeTab').before(...mine); else if (left) unit[0].before(...mine); else unit.at(-1).after(...mine);
    } else if (over.id) { $('#treeTab').before(drag); to = ''; }
    else { // in front of a chip = before the group; behind it = its first tab
      over[left ? 'before' : 'after'](drag);
      to = over.dataset.tg && left ? '' : gid;
    }
  });
  box.addEventListener('dragend', () => {
    if (!drag) return;
    const sid = drag.dataset.sid;
    drag.classList.remove('dragging');
    drag = null;
    if (sid && to !== undefined) { if (to) tabGroups.of[sid] = to; else delete tabGroups.of[sid]; }
    pruneTabGroups();
    saveTabs();
  });
}

// Open server tabs (in tab order) are remembered; Settings → General → reopen them at startup.
const tabIds = () => [...$('#tabs').querySelectorAll('.tab[data-sid]')].map(t => t.dataset.sid);
const saveTabs = () => { try { localStorage.setItem('openTabs', JSON.stringify([...tabIds(), ...frames.flatMap(frameTabIds)])); } catch { /* not remembered */ } };
// File Manager: open folders / download files with one click (default) or a double click. Settings → General.
// Upload permissions (file manager, non-Windows servers): 'ask' shows a popup on upload, 'keep' keeps each file's own
// permissions. Only 'keep' can be remembered: one fixed mode doesn't suit every kind of file (scripts, keys, texts).
// On a Windows computer it is always 'ask': files there have no Unix permissions to keep.
const uploadPerms = () => { try { return !IS_WIN && localStorage.getItem('uploadPerms') === 'keep' ? 'keep' : 'ask'; } catch { return 'ask'; } };
const setUploadPerms = v => { try { localStorage.setItem('uploadPerms', v); } catch { /* not remembered */ } };
// Owner / Group / Others × Read / Write / Execute ticks with the octal beside them. .value() → '644'.
function permPicker(mode = '644') {
  const bits = parseInt(mode, 8), who = ['Owner', 'Group', 'Others'], what = [['Read', 4], ['Write', 2], ['Execute', 1]];
  const boxes = who.map((_, i) => what.map(([, b]) => el('input', { type: 'checkbox', checked: !!(bits & (b << (3 * (2 - i)))) })));
  const value = () => boxes.map(row => row.reduce((n, cb, j) => n + (cb.checked ? what[j][1] : 0), 0)).join('');
  const oct = el('code', { className: 'permoct', textContent: value() });
  const box = el('div', { className: 'permgrid' }, el('span'), ...what.map(([w]) => el('small', { className: 'muted', textContent: w })),
    ...who.flatMap((w, i) => [el('span', { textContent: w }), ...boxes[i]]), el('span', { className: 'muted', textContent: 'Octal' }), oct);
  box.addEventListener('change', () => { oct.textContent = value(); });
  return Object.assign(box, { value });
}
// Before an upload to a non-Windows server: { keep } / { mode } for main, or undefined when the popup is cancelled.
async function askUploadPerms() {
  if (uploadPerms() === 'keep') return { keep: true };
  const keep = el('input', { type: 'radio', name: 'upPerm', checked: !IS_WIN }), set = el('input', { type: 'radio', name: 'upPerm', checked: IS_WIN });
  const picker = permPicker(), remember = el('input', { type: 'checkbox' });
  const rememberRow = el('label', { className: 'row' }, remember, 'Remember my choice for next uploads (change it in Settings → General)');
  const paint = () => {
    picker.classList.toggle('off', !set.checked);
    remember.disabled = set.checked; if (set.checked) remember.checked = false; // chosen permissions are for this upload only
    rememberRow.classList.toggle('off', set.checked);
    rememberRow.title = set.checked ? 'Chosen permissions apply to this upload only, because other files may need different ones.' : '';
  };
  keep.onchange = set.onchange = paint; paint();
  picker.addEventListener('change', () => { set.checked = true; paint(); });
  if (!await ask({ title: 'Permissions on the server', ok: 'Upload', body: [
    ...(IS_WIN ? [] : [el('label', { className: 'row' }, keep, 'Keep the permissions the files have on this computer'),
      el('label', { className: 'row' }, set, 'Set these permissions, for this upload only')]), picker,
    el('p', { className: 'hint', textContent: 'Folders also get Execute wherever Read is ticked, so they can be opened.' }),
    ...(IS_WIN ? [] : [rememberRow]),
  ] })) return undefined;
  if (set.checked) return { mode: picker.value() };
  if (remember.checked) setUploadPerms('keep');
  return { keep: true };
}
const termTimes = () => { try { const v = localStorage.getItem('termTimes'); return ['hover', 'always'].includes(v) ? v : 'off'; } catch { return 'off'; } }; // times beside terminal lines
const fmSingleClick = () => { try { return localStorage.getItem('fmClick') !== 'double'; } catch { return true; } };
const restoreTabsOn = () => { try { return localStorage.getItem('restoreTabs') === 'on'; } catch { return false; } };

// "+" opens a terminal on this computer as a server tab (Terminal only: no SSH, so no files/logs/metrics).
const LOCAL = 'local';
const LOCAL_SERVER = { id: LOCAL, name: 'localhost', host: 'localhost', local: true };
$('#localTab').onclick = () => openServer(LOCAL_SERVER);

// Tabs whose connection failed or dropped; one button reconnects them all.
// Only the tabs of the selected environment count (everything with "All environments").
const failedViews = () => [...views].filter(([sid, v]) => v.failed && inEnv(servers.find(x => x.id === sid) || v.server));
function paintReconnect() {
  const n = failedViews().length;
  $('#reconnAll').hidden = !n;
  $('#reconnAll').textContent = `⟳ Reconnect failed (${n})`;
  paintTabGroups(); // a collapsed group shows it too
}
$('#reconnAll').onclick = () => { for (const [sid] of failedViews()) reconnect(sid); };
// Fresh page in the same tab position; the tab on screen stays on screen.
function reconnect(sid) {
  const v = views.get(sid);
  if (!v) return;
  const s = servers.find(x => x.id === sid) || v.server, next = v.tabEl.nextSibling, cur = shownId, f = v.frame;
  v.dispose();
  views.delete(sid);
  const p = openServer(s); // adds the tab and shows it synchronously, then connects
  if (f) moveTab(sid, f, next); else next.before(views.get(sid).tabEl);
  layoutTabGroups();
  show(cur, true);
  saveTabs();
  paintReconnect();
  return p;
}

// ================= home: servers, groups, users =================
let servers = [], users = [], savedGroups = [], groupColors = {};
let muted = new Set(); // ids of servers whose notifications are muted
let homeMode = 'all'; // 'all' | 'fav' | 'users' | 'group:<name>'
const UNGROUPED = 'Ungrouped';
const groupOf = s => s.group || UNGROUPED;
const modeGroup = () => (homeMode.startsWith('group:') ? homeMode.slice(6) : null);
let collapsed = new Set();
try { collapsed = new Set(JSON.parse(localStorage.getItem('collapsedGroups')) || []); } catch { /* start expanded */ }
const saveCollapsed = () => { try { localStorage.setItem('collapsedGroups', JSON.stringify([...collapsed])); } catch { /* ignore */ } };

// ---- environments: each one holds parameters + groups + servers (see main.js "environments") ----
let envs = { list: [], groups: {}, parents: {} }; // parents: { group: the group it is in }, always in the same environment
let curEnv = 'all'; // switcher: 'all' or an environment id
try { curEnv = localStorage.getItem('curEnv') || 'all'; } catch { /* default */ }
const envById = id => envs.list.find(e => e.id === id);
const envIcon = e => (e?.shared ? '👥' : '👤'); // shared with the team / only yours
const envOfGroup = g => (envById(envs.groups[g]) ? envs.groups[g] : 'local');
const envOfServer = s => (s.team ? 'team' : s.group ? envOfGroup(s.group) : envById(s.env) ? s.env : 'local');
const under = g => groupsUnder(g, envs.parents); // the group and all its subgroups
const above = g => groupPath(g, envs.parents); // the groups it is in, top first
const groupText = s => (s.group ? [...above(s.group), s.group].join(' › ') : ''); // "Production › EU"
// Manual order of the servers: drag rows up / down in All Servers. { 'g:<group>' | 'e:<env id>' (ungrouped): [server ids] };
// a group without an entry keeps the default order. Open tabs follow it too.
let srvOrder = {};
try { srvOrder = JSON.parse(localStorage.getItem('srvOrder')) || {}; } catch { /* default order */ }
const saveSrvOrder = () => { try { localStorage.setItem('srvOrder', JSON.stringify(srvOrder)); } catch { /* not remembered */ } };
const orderKey = s => (s.group ? 'g:' + s.group : 'e:' + envOfServer(s));
const arrangeServers = list => arrange(list, orderKey, s => srvOrder[orderKey(s)]);
const byStarName = (a, b) => b.starred - a.starred || a.name.localeCompare(b.name); // the default order in All Servers
function setSrvOrder(key, ids) { // ids: null = back to the default order
  if (ids) srvOrder[key] = ids; else delete srvOrder[key];
  saveSrvOrder();
  if (ids) arrangeTabs(s => orderKey(s) === key);
}
// Open tabs of arranged servers swap places to match; a tab never leaves its tab group.
function arrangeTabs(which) {
  const tabs = tabIds().map(id => servers.find(s => s.id === id) || { id });
  const next = arrange(tabs, s => `${tabGroups.of[s.id] || ''}|${orderKey(s)}`, s => (s.host && which(s) ? srvOrder[orderKey(s)] : undefined));
  if (next.every((s, i) => s === tabs[i])) return;
  for (const s of next) $('#treeTab').before(views.get(s.id).tabEl);
  layoutTabGroups();
  saveTabs();
}
// A new tab of an arranged server goes next to the open tabs of its group, in that order (otherwise it stays last).
function placeTab(s) {
  const order = !s.local && srvOrder[orderKey(s)];
  if (!order || tabGroupOf(s.id)) return;
  const rank = id => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  const mates = tabIds().filter(id => id !== s.id && !tabGroupOf(id) && servers.some(x => x.id === id && orderKey(x) === orderKey(s)));
  if (!mates.length) return;
  const before = mates.find(id => rank(id) > rank(s.id)), tab = views.get(s.id).tabEl;
  if (before) views.get(before).tabEl.before(tab); else views.get(mates.at(-1)).tabEl.after(tab);
}
const inEnv = s => curEnv === 'all' || envOfServer(s) === curEnv;
// Keep alive checks only the selected environment's servers (all of them with "All environments").
const syncAvailScope = () => api.avail.scope(curEnv === 'all' ? null : servers.filter(inEnv).map(s => s.id)).catch(() => {});
// Environment used for a script run on a server (local terminals: the switcher's, or Local).
const runEnv = sid => { const s = servers.find(x => x.id === sid); return envById(s ? envOfServer(s) : curEnv) || envById('local'); };
const envVarsFor = sid => { const e = runEnv(sid); return e ? { ...e.vars, ENV: e.name } : {}; };
const envByKey = () => Object.fromEntries(envs.list.map(e => [e.key, e.vars || {}]));

async function refreshServers() {
  let mutedList;
  [servers, users, savedGroups, groupColors, envs, mutedList] = await Promise.all([api.servers.list(), api.users.list(), api.groups.list(), api.groups.colors(), api.envs.list(), api.mute.list()]);
  muted = new Set(mutedList);
  if (curEnv !== 'all' && !envById(curEnv)) curEnv = 'all';
  syncAvailScope();
  renderEnvSel();
  renderNav();
  paintTabs();
  renderServers();
  renderUsers();
  paintReconnect();
}

// Groups of the selected environment (all of them with "All environments"), each followed by its subgroups.
function groupNames() {
  const named = [...new Set([...savedGroups, ...servers.map(s => s.group).filter(Boolean)])]
    .filter(g => curEnv === 'all' || envOfGroup(g) === curEnv);
  return [...groupTree(named, envs.parents), ...(servers.some(s => !s.group && inEnv(s)) ? [UNGROUPED] : [])];
}

// Side menu "Servers" (Settings → Main menu): 'tree' = groups -> servers, folded by default, a click connects;
// 'flat' = one item, no tree.
const navMode = () => { try { const m = localStorage.getItem('navMode'); return m === 'flat' ? 'flat' : 'tree'; } catch { return 'tree'; } };
const navBgOn = () => { try { return localStorage.getItem('navBg') !== 'off'; } catch { return true; } }; // tree: server click stays on this page
let navOpen = false;
const navOpenGroups = new Set();
function navFold(name) { // a group, or '' for the whole tree
  if (!name) navOpen = !navOpen;
  else if (!navOpenGroups.delete(name)) navOpenGroups.add(name);
  renderNavTree();
}
// Tree click on a server: open its tab but stay on the page we are on (the tree keeps the focus).
function openInBackground(s) {
  if (!navBgOn()) return openServer(s);
  if (views.has(s.id)) return toast(`${s.name} is already open`);
  const cur = shownId;
  openServer(s); // shows the new page synchronously, then connects
  show(cur, true);
}
// Group clicked in the tree: All Servers page with only that group expanded.
function openGroupInAll(name) {
  collapsed = new Set(groupNames().filter(x => x !== name && !above(name).includes(x)));
  saveCollapsed();
  homeMode = 'all';
  renderNav(); renderServers();
  $('.content').scrollTop = 0;
}
function renderNavTree() {
  const mode = navMode(), on = mode !== 'flat', shown = on && navOpen;
  $('#navCaret').hidden = !on;
  $('#navCaret').textContent = shown ? '▾' : '▸';
  $('#navTree').hidden = !shown;
  if (!shown) return $('#navTree').replaceChildren();
  const srvRow = s => {
    const b = el('button', { className: 'navitem tsrv', title: `Click: connect in the background · Double click: open and focus (${s.host})`,
      onclick: e => { if (e.detail < 2) openInBackground(s); }, ondblclick: () => openServer(s), // open (or just switch to it) and focus
      oncontextmenu: e => { e.preventDefault(); navServerMenu(s); } },
      avMark(s.id, 'server'), el('span', { className: 'lbl', textContent: s.name }));
    b.dataset.sid = s.id;
    return b;
  };
  const caret = open => el('span', { className: 'tcaret', textContent: open ? '▾' : '▸' });
  const groupRows = name => { // the group, its subgroups, its own servers
    const members = arrangeServers(membersOf(name).filter(inEnv).sort((a, b) => a.name.localeCompare(b.name))), kids = subGroups(name, envs.parents);
    const open = navOpenGroups.has(name);
    const caretEl = caret(open);
    caretEl.onclick = e => { e.stopPropagation(); navFold(name); };
    const row = tintGroup(el('button', { className: 'navitem tgrp', title: `Open group ${name}`, onclick: () => openGroupInAll(name),
      oncontextmenu: e => { e.preventDefault(); navGroupMenu(name, members); } },
      caretEl, el('span', { className: 'lbl', textContent: name }), el('span', { className: 'count lbl', textContent: members.length })), name === UNGROUPED ? '' : name);
    const rows = [row, ...(open ? [...kids.flatMap(groupRows), ...members.filter(s => groupOf(s) === name).map(srvRow)] : [])];
    for (const r of rows) if (!r.style.getPropertyValue('--d')) r.style.setProperty('--d', above(name).length);
    return rows;
  };
  $('#navTree').replaceChildren(...groupNames().filter(n => !envs.parents[n]).flatMap(groupRows));
  paintSelection();
  paintAvail();
}
// Right-click in the tree: a server or a group.
async function navServerMenu(s) {
  const rdp = typeOf(s) === 'rdp';
  ({
    connect: () => openServer(s),
    bg: () => openInBackground(s),
    details: () => serverDetails(s),
    info: () => showServerInfo(s),
    mute: () => setMute([s.id], !isMuted(s.id)),
    edit: () => editServer(s),
    star: () => toggleStar(s),
    desktop: () => (rdp ? openRdp(s) : openDesktop(s)),
    delete: () => deleteServer(s),
    refreshName: () => refreshNames([s]),
  })[await api.menu(menuOrder([
    { id: 'connect', label: views.has(s.id) ? 'Open' : 'Connect' },
    { id: 'bg', label: 'Open in background', enabled: !views.has(s.id) },
    { sep: true },
    { id: 'details', label: 'Get server details' },
    { id: 'info', label: 'Server info' },
    { id: 'mute', label: isMuted(s.id) ? 'Unmute notifications' : 'Mute notifications' },
    { id: 'edit', label: 'Edit Server' },
    { id: 'refreshName', label: 'Refresh host name', enabled: !!s.autoName && canEdit(s) },
    { id: 'star', label: s.starred ? 'Unfavorite' : 'Favorite' },
    { id: 'desktop', label: rdpBusy(s.id) ? 'Show Remote Desktop' : rdp ? 'Open Remote Desktop' : 'Open desktop' },
    ...(canEdit(s) ? [{ sep: true }, { id: 'delete', label: 'Delete…' }] : []),
  ]))]?.();
}
// Servers with 'inherit host name': read each hostname now (connects briefly when no tab is open).
async function refreshNames(list) {
  const res = await Promise.allSettled(list.map(s => api.servers.refreshName(s.id)));
  const bad = res.filter(r => r.status === 'rejected');
  toast(bad.length ? `Refresh host name failed for ${bad.length} of ${list.length}: ${cleanErr(bad[0].reason)}` : list.length === 1 ? `Host name: ${res[0].value}` : `Refreshed ${list.length} host names`, !!bad.length);
  refreshServers();
}
async function navGroupMenu(name, members, inTable = false) {
  const open = navOpenGroups.has(name), closed = members.filter(s => !views.has(s.id));
  const ids = idsOfGroup(name), gm = allMuted(ids);
  const inherit = members.filter(s => s.autoName && canEdit(s));
  const arranged = [...new Set(members.map(orderKey))].filter(k => srvOrder[k]);
  const connectAll = async () => {
    if (closed.length > 5 && !(await ask({ title: `Connect ${closed.length} servers?`, body: `Opens a tab for every server in ${name}.`, ok: 'Connect all' }))) return;
    closed.forEach(openInBackground);
  };
  ({
    open: () => openGroupInAll(name),
    mute: () => setMute(ids, !gm),
    fold: () => navFold(name),
    connectAll,
    add: () => editServer({ group: name === UNGROUPED ? '' : name }),
    sub: () => editGroup('', envOfGroup(name), name),
    edit: () => editGroup(name),
    del: () => deleteGroup(name),
    delServers: () => deleteGroupServers(name, members),
    refreshNames: () => refreshNames(inherit),
    bulk: () => bulkEdit(name, members),
    byName: () => { arranged.forEach(k => setSrvOrder(k, null)); repaintOrder(); },
  })[await api.menu(menuOrder([
    ...(inTable ? [] : [{ id: 'open', label: 'Open group' }, { id: 'fold', label: open ? 'Collapse' : 'Expand' }, { sep: true }]),
    { id: 'connectAll', label: `Connect all${closed.length ? ` (${closed.length})` : ''}`, enabled: !!closed.length },
    { id: 'add', label: 'Add server to group…' },
    ...(canNest(name) ? [{ id: 'sub', label: 'Add subgroup…' }] : []),
    { sep: true },
    { id: 'mute', label: gm ? `Unmute all servers in ${name}` : `Mute all servers in ${name}`, enabled: ids.length > 0 },
    { id: 'refreshNames', label: `Refresh hosts names${inherit.length ? ` (${inherit.length})` : ''}`, enabled: !!inherit.length },
    { id: 'bulk', label: 'Edit Group Servers (bulk)…', enabled: members.length > 0 },
    { id: 'byName', label: 'Sort servers by name again', enabled: arranged.length > 0 }, // after dragging them into another order
    { sep: true },
    ...(name === UNGROUPED ? [] : [{ id: 'edit', label: 'Edit group…' }, { id: 'del', label: 'Delete group…' }]),
    { id: 'delServers', label: `Delete all servers in ${name}…`, enabled: members.some(canEdit) },
  ]))]?.();
}
$('#navCaret').onclick = e => { e.stopPropagation(); navFold(''); };
function setMode(mode) {
  homeMode = mode;
  srvLoc = null;
  const g = modeGroup();
  if (g) { collapsed.delete(g); saveCollapsed(); }
  renderNav();
  renderServers();
  $('.content').scrollTop = 0;
}

function renderNav() {
  const g = modeGroup();
  $('#navCount').textContent = servers.filter(inEnv).length;
  $('#favCount').textContent = servers.filter(s => s.starred && inEnv(s)).length || '';
  $('#userCount').textContent = users.length || '';
  $('#navAll').classList.toggle('active', homeMode === 'all');
  $('#navFav').classList.toggle('active', homeMode === 'fav');
  $('#navUsers').classList.toggle('active', homeMode === 'users');
  $('#navDeploy').classList.toggle('active', homeMode === 'deploy');
  $('#navApps').classList.toggle('active', homeMode === 'apps');
  $('#navScripts').classList.toggle('active', homeMode === 'scripts');
  $('#navBcast').classList.toggle('active', homeMode === 'bcast');
  $('#navVcenter').classList.toggle('active', homeMode === 'vcenter');
  $('#navPrl').classList.toggle('active', homeMode === 'parallels');
  $('#navGroups').replaceChildren(...groupNames().map(name => tintGroup(el('button', {
    className: 'navitem' + (g === name ? ' active' : ''), title: name, onclick: () => setMode(g === name ? 'all' : 'group:' + name), // click again = back to All Servers
  }, el('i', { textContent: name === UNGROUPED ? '◌' : envIcon(envById(envOfGroup(name))), title: name === UNGROUPED ? '' : `Environment: ${envById(envOfGroup(name))?.name}` }),
  el('span', { className: 'lbl', textContent: name }),
  el('span', { className: 'count lbl', textContent: membersOf(name).filter(inEnv).length }),
  ...(name === UNGROUPED ? [] : [iconBtn('✎', `Edit group ${name}`, () => editGroup(name), 'icon gedit lbl')])), name === UNGROUPED ? '' : name)));
  renderNavTree();
  $('#navEnvs').classList.toggle('active', homeMode === 'envs');
  $('#envCount').textContent = envs.list.length || '';
  $('#envsView').hidden = homeMode !== 'envs';
  if (homeMode === 'envs') renderEnvPage();
  $('#serversView').hidden = ['users', 'deploy', 'apps', 'scripts', 'bcast', 'envs', 'vcenter', 'parallels'].includes(homeMode);
  $('#usersView').hidden = homeMode !== 'users';
  paintSrvPanel(); // the details panel belongs to the All Servers / Favorites / group pages only
  $('#deployView').hidden = homeMode !== 'deploy';
  $('#appsView').hidden = homeMode !== 'apps';
  $('#scriptsView').hidden = homeMode !== 'scripts';
  $('#bcastView').hidden = homeMode !== 'bcast';
  $('#vcenterView').hidden = homeMode !== 'vcenter';
  $('#prlView').hidden = homeMode !== 'parallels';
  $('#home .content').classList.toggle('flush', homeMode === 'deploy');
  $('#home .content').classList.toggle('fill', ['scripts', 'bcast', 'envs'].includes(homeMode));
  if (homeMode === 'deploy') deploys ||= initDeployments($('#deployView .panel'));
  if (homeMode === 'apps') apps ||= initApplications($('#appsView .panel'));
  if (homeMode === 'scripts') homeScripts().load();
  if (homeMode === 'bcast') bcastOptions();
  $('#vcPanel').hidden = $('#vcJobs').hidden = true;
  if (homeMode === 'vcenter') (vmPanel ||= initVcenter($('#vcenterView'))).load();
  if (homeMode === 'parallels') showPrlHome();
  // suggestions for the server form
  $('#usernameList').replaceChildren(...users.map(u => el('option', { value: userText(u) })));
}

// ---- alerts on the home table ----
// serverId -> Map(metric -> { val, threshold, since }) for alerts currently above their limit (set by each server page).
const alertState = new Map();
const METRIC_NAME = { cpu: 'CPU', mem: 'Memory', disk: 'Disk' };
const METRIC_ICON = { // same shapes as the Metrics cards
  cpu: 'M13 2 4 14h7l-1 8 9-12h-7l1-8z',
  mem: 'M3 8h18v9H3z M7 8V5 M12 8V5 M17 8V5 M7 17v2 M12 17v2 M17 17v2 M7 11.5h3v2H7z M14 11.5h3v2h-3z',
  disk: 'M5 3h14v18H5z M5 9h14 M5 15h14 M8 6h3 M8 12h3 M8 18h3',
};
function metricIcon(k) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'micon m-' + k);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', METRIC_ICON[k]);
  svg.append(path);
  return svg;
}
// Red metric icons while an alert is firing; a quiet bell when alerts are set but all is fine.
// Hover shows what's wrong (or what's watched) and a jump to that server's Metrics tab.
function alertCell(s) {
  const firing = alertState.get(s.id);
  const set = Object.entries(s.alerts || {}).filter(([, a]) => a.on);
  if (!firing?.size && !set.length) return el('td', { className: 'alertcell' });
  const lines = firing?.size
    ? [...firing].map(([k, f]) => el('div', { className: 'aline fire' }, metricIcon(k),
      el('span', { textContent: `${METRIC_NAME[k]} at ${Math.round(f.val)}% — above your ${f.threshold}% alert · since ${new Date(f.since).toLocaleTimeString()}` })))
    : [el('div', { className: 'aline', textContent: views.get(s.id)?.connId ? 'All within limits.' : 'Not connected — alerts are checked only while connected.' })];
  const watched = set.map(([k, a]) => `${METRIC_NAME[k]} > ${a.threshold}%`).join(' · ');
  return el('td', { className: 'alertcell' },
    el('span', { className: 'abadge' + (firing?.size ? ' fire' : '') },
      ...(firing?.size ? [...firing.keys()].map(metricIcon) : [el('span', { className: 'bell', textContent: '🔔' })])),
    el('div', { className: 'apop' },
      el('b', { textContent: firing?.size ? `🔔 Alert on ${s.name}` : `Alerts on ${s.name}` }),
      ...lines,
      watched ? el('small', { className: 'muted', textContent: `Watching: ${watched}` }) : null,
      el('button', { className: 'sm primary', textContent: 'Open Metrics →', onclick: e => { e.stopPropagation(); openMetrics(s); } })));
}
async function openMetrics(s) {
  if (!views.has(s.id)) await openServer(s); // connects (alerts only fire on connected servers anyway)
  const v = views.get(s.id);
  if (!v) return;
  show(s.id);
  v.pickPanel?.('stats');
}

// ---- availability (probed in main, pushed every interval) ----
// Painted in place (data-av="<serverId>:<server|ssh|desk>") so a refresh never rebuilds the table.
let avail = {};
const AV_NAME = { server: 'Server', ssh: 'SSH', desk: 'Desktop' };
const avMark = (id, key) => {
  const e = el('span', { className: 'av' });
  e.dataset.av = `${id}:${key}`;
  return e;
};
// Button label on the left, protocol status on the right (buttons share one width, see .actions .desk/.conn).
const withAv = (btn, id, key) => {
  const label = btn.textContent.replace(/^[^\p{L}\p{N}]+/u, ''); // the icon replaces the leading emoji / arrow
  btn.replaceChildren(tiSvg(key === 'desk' ? 'device-desktop' : /^Open/.test(label) ? 'external-link' : 'terminal-2'), el('span', { className: 'blbl', textContent: label }), avMark(id, key));
  return btn;
};
// Green = answered, red = failed check (refused or no answer), grey = not checked yet / checking off.
function paintAvail() {
  for (const e of $$('[data-ud]')) {
    const ids = e.dataset.ud ? e.dataset.ud.split(',') : [];
    const up = ids.filter(id => avail[id]?.server === 'up').length, down = ids.filter(id => avail[id] && avail[id].server !== 'up').length;
    e.replaceChildren(el('span', { className: 'on', textContent: `● ${up}` }), el('span', { className: 'off', textContent: `● ${down}` }));
    e.title = `${up} online · ${down} offline · ${ids.length - up - down} not checked`;
  }
  for (const e of $$('[data-av]')) {
    const [id, key] = e.dataset.av.split(':');
    const a = avail[id];
    const st = !a ? 'none' : a[key] === 'up' ? 'up' : 'down';
    e.className = 'av ' + st;
    const tip = !a ? `${AV_NAME[key]}: not checked yet (or checking is off in Settings / for this server)`
      : `${AV_NAME[key]}: ${st === 'up' ? 'available' : 'not available'} · checked ${new Date(a.at).toLocaleString()}`;
    if (key === 'server') e.dataset.tip = tip; // State column: instant CSS tooltip (native title waits ~2 s)
    else e.title = tip;
  }
}
// OS popup (HTML5 Notification = native notification in Electron). Off in Settings → notifications.
const notifyOn = () => { try { return localStorage.getItem('notify') !== 'off'; } catch { return true; } };
// Module a server page opens on (Settings → "Open servers in"). Default: File Manager.
const PANELS = ['files', 'term', 'logs', 'stats', 'inv'];
const defaultPanel = () => { try { const p = localStorage.getItem('defaultPanel'); return PANELS.includes(p) ? p : 'files'; } catch { return 'files'; } };
// Inventory view a server page starts in (Settings → "Inventory: show sections as"): 'tabs' | 'cards'.
const invView = () => { try { return localStorage.getItem('invView') === 'cards' ? 'cards' : 'tabs'; } catch { return 'tabs'; } };
// Settings → Inventory: when sampling starts ('open' | 'connect') and the default refresh rate in seconds (0 = only once).
const invStart = () => { try { return localStorage.getItem('invStart') === 'connect' ? 'connect' : 'open'; } catch { return 'open'; } };
const INV_RATES = [0, 10, 30, 60, 300];
const invRefresh = () => { try { const n = Number(localStorage.getItem('invRefresh')); return INV_RATES.includes(n) ? n : 0; } catch { return 0; } };
function notify(title, body) {
  try { if (notifyOn()) new Notification(title, { body }); } catch { /* notifications blocked */ }
}
let availNotify = { notifyApp: false, notifyOs: true };
api.settings.get().then(s => { availNotify = s.avail; });
function onAvail(next) {
  for (const [id, a] of Object.entries(next)) {
    const was = avail[id]?.server;
    if (!was || was === a.server || a.byLogin) continue; // first check, no change, or your own connect (you saw the result): stay quiet
    const s = servers.find(x => x.id === id);
    if (!s || isMuted(s.id)) continue;
    const msg = a.server === 'up' ? `✅ ${s.name} is back up` : `⛔ ${s.name} is not responding`;
    if (availNotify.notifyOs) notify(msg, s.host); // Settings → Keep alive → Notify on down / up
    if (availNotify.notifyApp) toast(`${msg} (${s.host})`, a.server !== 'up');
  }
  avail = next;
  if ($('#availFilter').value !== 'all') renderServers(); // the filtered list may have changed
  else paintAvail();
}
api.avail.onUpdate(onAvail);
api.avail.get().then(a => { avail = a; $('#availFilter').value === 'all' ? paintAvail() : renderServers(); });

// OS tag comes from the detected OS (refreshed every connect), not stored in s.tags, so it never goes stale.
const OS_TAG = { linux: "Linux", windows: "Windows", macos: "Mac" };
const tagsOf = s => { const t = OS_TAG[s.os], own = s.tags || []; return t && !own.includes(t) ? [...own, t] : own; };

// ---- mute notifications: per server, and in bulk per group / environment (the bulk action sets every member) ----
const isMuted = id => muted.has(id);
const speakerSvg = off => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4z" fill="currentColor" fill-opacity=".25"/>${off ? '<path d="M3 3l18 18"/>' : '<path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>'}</svg>`; // static markup (Feather-style speaker)
const membersOf = name => { const g = new Set(under(name)); return servers.filter(s => g.has(groupOf(s))); }; // with its subgroups' servers
const idsOfGroup = name => membersOf(name).map(s => s.id);
const canNest = name => name !== UNGROUPED && envOfGroup(name) !== 'team'; // team groups: only your own groups take new subgroups
const idsOfEnv = id => servers.filter(s => envOfServer(s) === id).map(s => s.id);
const allMuted = ids => ids.length > 0 && ids.every(isMuted);
function paintMuteBtn(b, on, what) {
  b.innerHTML = speakerSvg(on);
  b.classList.toggle('muted', on);
  b.title = on ? `Notifications muted for ${what}. Click to unmute` : `Mute notifications for ${what}`;
  b.setAttribute('aria-pressed', String(on));
}
async function setMute(ids, on) {
  try { muted = new Set(await api.mute.set(ids, on)); } catch (e) { return toast(cleanErr(e), true); }
  repaintMute();
}
function muteBtn(ids, what, tag = 'button', extra = '') { // tag 'span' inside other buttons (a button can't hold a button)
  const b = el(tag, tag === 'button' ? { type: 'button', className: 'icon mutebtn ' + extra } : { className: 'mutebtn ' + extra, role: 'button' });
  paintMuteBtn(b, allMuted(ids), what);
  b.onclick = ev => { ev.stopPropagation(); setMute(ids, !allMuted(ids)); };
  return b;
}
function repaintMute() {
  renderServers(); renderNavTree();
  if (homeMode === 'envs') renderEnvPage();
  for (const v of views.values()) v.paintMute?.();
}
// Opens (or switches to) the server tab with its Info window showing.
function showServerInfo(s, tab = 'info') {
  openServer(s);
  views.get(s.id)?.openInfo?.(tab);
}
// Label / value rows and a titled card, shared by the server Info windows.
const dField = (k, v) => (v || v === 0 ? el('div', { className: 'dfield' }, el('span', { className: 'dk', textContent: k }), el('span', { className: 'dv mono', textContent: String(v) })) : null);
const inheritedTag = s => (s.autoName ? el('small', { className: 'inherited', textContent: 'inherited from host', title: 'The name follows the server hostname (updated on connect, or with Refresh host name)' }) : null);
const dSec = (title, ...items) => el('section', { className: 'dsec' }, el('h6', { textContent: title }), ...items.filter(Boolean));

// All Servers: click a row = select it and show its details on the right; click again = close; double click = connect.
let selSrv = null; // id of the selected server
// Multi-select (also the vCenter VM list): Cmd/Ctrl+click adds or removes one, Shift+click takes the range from the last
// one picked. → the row the next range starts from
function multiSelect(set, e, order, id, anchor) {
  if (e.shiftKey && order.includes(anchor)) {
    const [a, b] = [order.indexOf(anchor), order.indexOf(id)].sort((x, y) => x - y);
    if (!(e.metaKey || e.ctrlKey)) set.clear();
    for (const k of order.slice(a, b + 1)) set.add(k);
    return anchor;
  }
  if (!set.delete(id)) set.add(id);
  return id;
}
const srvSel = new Set(); // ids picked in All Servers
let srvAnchor = null;
// The group menu's actions, on the picked servers only.
async function selectionMenu() {
  const members = servers.filter(s => srvSel.has(s.id)), ids = members.map(s => s.id), gm = allMuted(ids);
  const closed = members.filter(s => !views.has(s.id)), inherit = members.filter(s => s.autoName && canEdit(s));
  const connectAll = async () => {
    if (closed.length > 5 && !(await ask({ title: `Connect ${closed.length} servers?`, body: 'Opens a tab for every selected server.', ok: 'Connect all' }))) return;
    closed.forEach(openInBackground);
  };
  ({
    connectAll,
    mute: () => setMute(ids, !gm),
    refreshNames: () => refreshNames(inherit),
    bulk: () => bulkEdit('selected', members),
    delServers: () => deleteGroupServers('', members),
  })[await api.menu(menuOrder([
    { id: 'connectAll', label: `Connect all${closed.length ? ` (${closed.length})` : ''}`, enabled: !!closed.length },
    { sep: true },
    { id: 'mute', label: gm ? 'Unmute selected servers' : 'Mute selected servers' },
    { id: 'refreshNames', label: `Refresh hosts names${inherit.length ? ` (${inherit.length})` : ''}`, enabled: !!inherit.length },
    { id: 'bulk', label: `Edit ${members.length} Servers (bulk)…` },
    { sep: true },
    { id: 'delServers', label: `Delete ${members.length} selected servers…`, enabled: members.some(canEdit) },
  ]))]?.();
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && srvSel.size && !$('#serversView').hidden && !document.querySelector('dialog[open]')) { srvSel.clear(); paintSelection(); }
});
function paintSelection() {
  for (const tr of document.querySelectorAll('#serverRows tr.srow')) tr.classList.toggle('sel', tr.dataset.sid === selSrv || srvSel.has(tr.dataset.sid));
}
async function paintSrvPanel() {
  const box = $('#srvPanel'), id = selSrv;
  if (id && !servers.some(x => x.id === id)) selSrv = null; // deleted meanwhile
  box.hidden = !selSrv || $('#serversView').hidden;
  paintSelection();
  if (box.hidden) return;
  const { s, table } = await detailsTable(servers.find(x => x.id === selSrv));
  if (selSrv !== s.id) return; // another row was picked while loading
  box.replaceChildren(
    el('div', { className: 'sphead' }, el('b', { textContent: s.name, title: s.name }), inheritedTag(s), el('span', { className: 'grow' }),
      iconBtn('×', 'Close details', () => { selSrv = null; paintSrvPanel(); })),
    table,
    el('div', { className: 'spacts' },
      el('button', { type: 'button', className: 'sm primary', textContent: '▶ Connect', onclick: () => openInBackground(s) }),
      el('button', { type: 'button', className: 'sm', textContent: '✎ Edit', onclick: () => editServer(s) })));
}
// Drag the panel's left edge to resize it (width remembered).
for (const box of [$('#srvPanel'), $('#vcPanel'), $('#vcJobs')]) {
  try { const w = Number(localStorage.getItem('srvPanelW')); if (w) box.style.width = `${w}px`; } catch { /* default */ }
  box.addEventListener('mousedown', e => {
    if (e.target !== box || e.clientX - box.getBoundingClientRect().left > 7) return;
    e.preventDefault();
    const right = box.getBoundingClientRect().right;
    const move = ev => { box.style.width = `${Math.min(720, Math.max(260, right - ev.clientX))}px`; };
    const up = () => {
      document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('resizing');
      try { localStorage.setItem('srvPanelW', parseInt(box.style.width, 10)); } catch { /* not remembered */ }
    };
    document.body.classList.add('resizing');
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  });
}
let clickTimer = 0;
function serverRow(s, popup = false) {
  const tr = el('tr', { className: 'srow' + (alertState.get(s.id)?.size ? ' alerting' : '') + (selSrv === s.id || (!popup && srvSel.has(s.id)) ? ' sel' : '') },
    el('td', { className: 'state' }, avMark(s.id, 'server')),
    el('td', { className: 'sname' }, el('span', { className: 'sico' }, tiSvg('server')), el('b', { textContent: s.name, title: s.osInfo || '' }), teamBadge(s), featureOn('apps') && (s.notifications || []).some(n => !n.read)
      ? el('span', { className: 'appinfo-bell', title: 'Unread application notifications (server details → Notifications)', textContent: '🔔 ' + s.notifications.filter(n => !n.read).length }) : null,
      el('small', { className: 'ip mono', textContent: s.host })),
    el('td', {}, el('span', { className: 'proto ' + typeOf(s), textContent: typeOf(s).toUpperCase() })),
    el('td', { className: 'mono', title: s.userLabel ? `Login: saved user "${s.userLabel}"` : '' },
      `${s.username ? s.username + '@' : ''}${s.host}` + (s.port !== defaultPort(s) ? `:${s.port}` : ''),
      s.userLabel ? el('span', { className: 'ulink', textContent: ' 👤' }) : null),
    el('td', {}, ...tagsOf(s).map(t => el('span', { className: 'tag', textContent: t }))),
    el('td', { className: 'details muted', textContent: s.details || '', title: s.details || '' }),
    alertCell(s),
    el('td', { className: 'muted', textContent: ago(s.lastSeen) }),
    el('td', { className: 'r actions' },
      muteBtn([s.id], s.name),
      tiBtn('star', s.starred ? 'Unfavorite' : 'Favorite', () => toggleStar(s), 'icon' + (s.starred ? ' star on' : '')),
      tiBtn('edit', canEdit(s) ? 'Edit' : 'Your login for this team server', () => editServer(s)),
      ...teamBtns('server', s, refreshServers),
      canEdit(s) ? tiBtn('trash', 'Delete', () => deleteServer(s), 'icon danger') : null,
      withAv(deskBtn(typeOf(s) === 'rdp'
        ? iconBtn('🖥 Desktop', `Open Remote Desktop (RDP, port ${s.port})`, () => openRdp(s), 'desk')
        : iconBtn(...(DESKTOP[s.os] || DESKTOP['']), () => openDesktop(s), 'desk'), s.id), s.id, 'desk'),
      withAv(iconBtn(views.has(s.id) ? '↗ Open' : '▶ SSH',
        typeOf(s) === 'rdp' ? `Open SSH (Windows OpenSSH, port ${s.sshPort || 22}) with the same login` : 'Connect', () => connectServer(s), 'primary conn'), s.id, 'ssh')));
  tr.dataset.sid = s.id;
  if (!popup) {
    dragSrc(tr, { srv: s });
    serverDrop(tr, s);
  }
  const inList = () => !!tr.closest('#serverRows'); // multi-select: the page's list, not the popover or Environments
  tr.oncontextmenu = e => {
    e.preventDefault();
    if (inList() && srvSel.size > 1 && srvSel.has(s.id)) return selectionMenu();
    if (inList()) { srvSel.clear(); paintSelection(); }
    navServerMenu(s);
  };
  tr.onmousedown = e => { if (e.shiftKey && inList()) e.preventDefault(); }; // no text highlight on a range
  tr.onclick = e => {
    if (e.target.closest('button, a')) return; // action buttons keep their own meaning
    if ((e.metaKey || e.ctrlKey || e.shiftKey) && inList()) {
      clearTimeout(clickTimer);
      if (!srvSel.size && selSrv) { srvSel.add(selSrv); srvAnchor = selSrv; }
      selSrv = null;
      srvAnchor = multiSelect(srvSel, e, [...document.querySelectorAll('#serverRows tr.srow')].map(x => x.dataset.sid), s.id, srvAnchor);
      return paintSrvPanel();
    }
    if (e.detail > 1) return;
    if (inList()) { srvSel.clear(); srvAnchor = s.id; selectLoc(envOfServer(s), s.group || '', false); paintSelection(); }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { selSrv = selSrv === s.id ? null : s.id; paintSrvPanel(); }, 220); // a double click cancels this
  };
  tr.ondblclick = e => {
    if (e.target.closest('button, a') || e.metaKey || e.ctrlKey || e.shiftKey) return;
    clearTimeout(clickTimer);
    if (views.has(s.id)) show(s.id); // already open: just switch to its tab
    else openInBackground(s);
  };
  return tr;
}

// Availability filter (State column): all / up / down / not checked yet.
const availOk = s => {
  const f = $('#availFilter').value;
  if (f === 'all') return true;
  const st = avail[s.id]?.server;
  return f === 'up' ? st === 'up' : f === 'down' ? st && st !== 'up' : !st;
};
// OS filter: the OSes of the existing servers, plus Unknown when a server's OS isn't known yet.
const osKey = s => s.os || (typeOf(s) === 'rdp' ? 'windows' : '') || 'unknown';
const osOk = s => { const f = $('#osFilter').value; return !f || f === 'all' || osKey(s) === f; };
const setOsOpts = coloredFilter($('#osFilter'), [['all', 'All OS', '']], 'Filter by operating system');
let osOptsKey = '';
function paintOsFilter() {
  const keys = [...new Set(servers.map(osKey))].sort((a, b) => (a === 'unknown') - (b === 'unknown') || a.localeCompare(b));
  if (keys.join() === osOptsKey) return;
  osOptsKey = keys.join();
  $('#osFilter').dataset.v = $('#osFilter').value; // keep the pick while the list changes
  setOsOpts([['all', 'All OS', ''], ...keys.map(k => [k, k === 'unknown' ? 'Unknown' : OS_TAG[k] || k, ''])]);
  delete $('#osFilter').dataset.v;
}
$('#osFilter').onchange = renderServers;
// Tabler icon from the sprite in index.html (#t-<name>).
const tiSvg = n => { const e = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); e.setAttribute('class', 'ti'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#t-' + n); e.append(u); return e; };
const tiBtn = (n, title, fn, cls = 'icon') => { const b = iconBtn('', title, fn, cls); b.append(tiSvg(n)); return b; };
const chev = shut => { const e = el('span', { className: 'caret' }); e.append(tiSvg(shut ? 'chevron-right' : 'chevron-down')); return e; };
// All Servers view: 'tree' (Option A, details on hover) or 'grid' (every column: IP, tags, …).
const srvView = () => { try { return localStorage.getItem('srvView') === 'grid' ? 'grid' : 'tree'; } catch { return 'tree'; } };
// Button + popover to choose which server fields a page shows. views: { <view>: { title, fields: [[key, label, …]], def: [keys] } };
// each view keeps its own choice (localStorage). The popover lives outside the page, so it stays open while that is redrawn.
function fieldPicker({ id, key, button, view, changed, views }) {
  let saved; try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* defaults */ }
  const sets = Object.fromEntries(Object.entries(views).map(([v, d]) => [v, new Set(Array.isArray(saved?.[v]) ? saved[v] : d.def)]));
  const pop = el('div', { id, className: 'fieldspop', popover: 'auto' });
  const save = () => { try { localStorage.setItem(key, JSON.stringify(Object.fromEntries(Object.entries(sets).map(([v, s]) => [v, [...s]])))); } catch { /* not remembered */ } changed(); };
  const fill = () => {
    const v = view(), set = sets[v];
    pop.replaceChildren(el('b', { textContent: views[v].title }),
      el('label', {}, el('input', { type: 'checkbox', checked: true, disabled: true }), ' Server name'),
      ...views[v].fields.map(([k, label]) => el('label', {}, el('input', { type: 'checkbox', checked: set.has(k),
        onchange: e => { if (e.target.checked) set.add(k); else set.delete(k); save(); } }), ' ' + label)),
      el('button', { type: 'button', className: 'linkbtn', textContent: 'Reset to default', onclick: () => { sets[v] = new Set(views[v].def); save(); fill(); } }));
  };
  pop.addEventListener('beforetoggle', e => {
    if (e.newState !== 'open') return;
    fill();
    const r = $(button).getBoundingClientRect();
    pop.style.top = r.bottom + 4 + 'px';
    pop.style.right = Math.max(8, innerWidth - r.right) + 'px';
  });
  document.body.append(pop);
  return { pop, has: (v, k) => sets[v].has(k), list: v => [...sets[v]] };
}
// All Servers: the table gets the chosen fields as data-f; style.css shows or hides the cells by it.
const SRV_FIELDS = [['type', 'Type'], ['conn', 'Connection (user@address)'], ['tags', 'Tags'], ['details', 'Details'], ['alerts', 'Alerts'], ['seen', 'Last seen']];
const srvFields = fieldPicker({ id: 'srvFieldsPop', key: 'srvFields', button: '#srvFields', view: srvView, changed: () => renderServers(), views: {
  tree: { title: 'Fields in the tree', fields: [['host', 'Address'], ...SRV_FIELDS], def: ['host', 'alerts'] },
  grid: { title: 'Fields in the table', fields: [['state', 'State'], ...SRV_FIELDS, ['actions', 'Actions']], def: ['state', ...SRV_FIELDS.map(f => f[0]), 'actions'] },
} });
$('#srvFields').popoverTargetElement = srvFields.pop;
// Online / offline counters (painted by paintAvail as checks come in).
const upDown = list => { const e = el('span', { className: 'updown' }); e.dataset.ud = list.map(s => s.id).join(','); return e; };
// Drag and drop: servers up / down between other servers (order, and their group if it is another one), or onto a group / environment;
// groups onto a group (= into it) or an environment (= its top).
let dragItem = null; // { srv } | { grp, env }
function dragSrc(row, item, title) {
  row.draggable = true;
  if (title) row.title = title;
  row.ondragstart = ev => { dragItem = item; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', item.grp || item.srv.name); row.classList.add('dragging'); };
  row.ondragend = () => { dragItem = null; row.classList.remove('dragging'); document.querySelectorAll('#serverRows .over').forEach(x => x.classList.remove('over')); clearIns(); };
}
const clearIns = () => document.querySelectorAll('.ins-before, .ins-after').forEach(x => x.classList.remove('ins-before', 'ins-after'));
// group: target group name ('' = ungrouped in envId), or null for an environment row.
function dropZone(row, envId, group) {
  const ok = d => d && envId !== 'team' && (d.srv
    ? !d.srv.team && ((group ?? '') !== (d.srv.group || '') || envOfServer(d.srv) !== envId)
    : !(group && under(d.grp).includes(group)) && (d.env !== envId || (group || '') !== (envs.parents[d.grp] || '')));
  row.ondragover = ev => { if (ok(dragItem)) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'move'; row.classList.add('over'); } };
  row.ondragleave = ev => { if (!row.contains(ev.relatedTarget)) row.classList.remove('over'); };
  row.ondrop = async ev => {
    ev.preventDefault(); row.classList.remove('over');
    const d = dragItem; dragItem = null;
    if (!ok(d)) return;
    if (d.grp) return moveGroup(d.grp, envId, group || '');
    await moveServer(d.srv, envId, group ?? '');
    refreshServers();
  };
}
async function moveServer(s, envId, group) { // true = moved
  try {
    await api.servers.save({ ...s, group, env: envId });
    toast(`${s.name} moved to ${group || `${envById(envId)?.name} (no group)`}`);
    return true;
  } catch (err) { toast(cleanErr(err), true); return false; }
}
// A server row takes a dragged server above or below it: a new order in its own group, or a move into this group at that place.
// Team servers can be put in order (only for you), not moved. A dragged group is handled as on the group's row.
function serverDrop(row, s) {
  const envId = envOfServer(s), key = orderKey(s);
  dropZone(row, envId, s.group || '');
  const { ondragover, ondragleave, ondrop } = row;
  const ok = d => d.id !== s.id && (orderKey(d) === key || (!d.team && envId !== 'team'));
  const isAfter = ev => { const r = row.getBoundingClientRect(); return ev.clientY > r.top + r.height / 2; };
  row.ondragover = ev => {
    const d = dragItem?.srv;
    if (!d) return ondragover(ev);
    if (!ok(d)) return;
    ev.preventDefault(); ev.dataTransfer.dropEffect = 'move';
    const after = isAfter(ev);
    row.classList.toggle('ins-after', after); row.classList.toggle('ins-before', !after);
  };
  row.ondragleave = ev => { ondragleave(ev); if (!row.contains(ev.relatedTarget)) row.classList.remove('ins-before', 'ins-after'); };
  row.ondrop = async ev => {
    const d = dragItem?.srv;
    if (!d) return ondrop(ev);
    ev.preventDefault(); dragItem = null; clearIns();
    if (!ok(d)) return;
    const after = isAfter(ev), same = orderKey(d) === key;
    if (!same && !(await moveServer(d, envId, s.group || ''))) return;
    // the whole group in its current order, also what a search or filter hides now
    const ids = arrangeServers(servers.filter(x => orderKey(x) === key).sort(byStarName)).map(x => x.id);
    if (!same) await refreshServers(); // the server is in its new group before its tab is placed
    setSrvOrder(key, moveId(ids, d.id, s.id, after));
    repaintOrder();
  };
}
function repaintOrder() {
  renderServers(); renderNavTree();
  if (homeMode === 'envs') renderEnvPage();
}
// All Servers tree rows (environment → group → server), shared by the All Servers page and the + popover.
// shut(key) / fold(key): fold state ('env:<id>' or group name). popup(tr, s): the popover adapts each server row (no drag and drop).
function serverTreeRows(list, { q = '', g = '', nested = false, shut: isShut, fold, popup = null }) {
  const fav = !popup && homeMode === 'fav', filtered = !popup && ($('#availFilter').value !== 'all' || $('#osFilter').value !== 'all'); // the page's filters, not the popover's
  const groupRow = (name, envId, depth = 0) => {
    const own = list.filter(s => groupOf(s) === name && (name !== UNGROUPED || !nested || envOfServer(s) === envId));
    const kids = subGroups(name, envs.parents).flatMap(k => groupRow(k, envId, depth + 1));
    const inside = new Set(under(name)), members = name === UNGROUPED ? own : list.filter(s => inside.has(groupOf(s)));
    if (!members.length && (q || fav || (nested && name === UNGROUPED))) return []; // empty groups show only when not filtering
    const shut = !q && isShut(name); // searching always shows matches
    const tr = el('tr', {
      className: 'grprow' + (shut ? ' shut' : '') + (depth ? ' sub' : ''), oncontextmenu: e => { e.preventDefault(); navGroupMenu(name, members, true); },
      onclick: () => { if (!popup) selectLoc(envId, name === UNGROUPED ? '' : name); fold(name); },
    }, el('td', { colSpan: 9 },
      chev(shut), el('span', { className: 'fico' }, tiSvg('folder')),
      el('b', { textContent: name }),
      ...(name !== UNGROUPED && !depth && !nested && curEnv === 'all' ? [el('small', { className: 'muted', textContent: envById(envOfGroup(name))?.name })] : []),
      el('small', { className: 'muted gn', textContent: `${members.length} server${members.length === 1 ? '' : 's'}` }),
      upDown(members),
      el('span', { className: 'grow' }),
      muteBtn(members.map(s => s.id), `all servers in ${name}`, 'button', 'grpmute'),
      el('span', { className: 'gacts' },
        ...(name === UNGROUPED ? [] : [tiBtn('edit', `Edit group ${name}`, () => editGroup(name)), tiBtn('trash', `Delete group ${name}`, () => deleteGroup(name), 'icon danger')]),
        ...(canNest(name) ? [tiBtn('users-group', `Add a subgroup to ${name}`, () => editGroup('', envId, name))] : []),
        tiBtn('plus', `Add a server to ${name}`, () => editServer({ group: name === UNGROUPED ? '' : name, env: envId })))));
    tintGroup(tr, name === UNGROUPED ? '' : name);
    if (!popup) {
      if (name !== UNGROUPED && envId !== 'team') dragSrc(tr, { grp: name, env: envId }, `Drag onto a group or an environment to move group ${name} there`);
      dropZone(tr, envId, name === UNGROUPED ? '' : name);
    }
    tr.dataset.grp = name;
    if (!popup) markLoc(tr, envId, name === UNGROUPED ? '' : name);
    tr.style.setProperty('--d', depth);
    return [tr, ...(shut ? [] : [...kids, ...own.map(m => {
      const r = popup ? popup(serverRow(m, true), m) : serverRow(m);
      r.style.setProperty('--d', depth);
      return r;
    })])];
  };
  const rows = [];
  if (nested) {
    for (const e of envs.list) {
      const names = groupNames().filter(n => n !== UNGROUPED && envOfGroup(n) === e.id);
      const all = list.filter(s => envOfServer(s) === e.id);
      if (!all.length && (q || fav || filtered)) continue;
      const shut = !q && isShut('env:' + e.id);
      const tr = el('tr', { className: 'envtr' + (shut ? ' shut' : ''), onclick: () => { if (!popup) selectLoc(e.id, ''); fold('env:' + e.id); }, oncontextmenu: ev => { ev.preventDefault(); envMenu(e); } }, el('td', { colSpan: 9 },
        chev(shut), el('span', { className: 'ebar' }),
        el('b', { textContent: e.name, title: e.shared ? 'Shared with the team' : 'Only yours' }),
        el('small', { className: 'muted', textContent: `${names.length} group${names.length === 1 ? '' : 's'} · ${all.length} server${all.length === 1 ? '' : 's'}` }),
        upDown(all), el('span', { className: 'grow' }),
        el('span', { className: 'gacts' }, muteBtn(all.map(s => s.id), `all servers in ${e.name}`),
          ...(e.id === 'team' ? [] : [tiBtn('users-group', `Add a group to ${e.name}`, () => editGroup('', e.id))]),
          tiBtn('edit', 'Edit environment', () => editEnv(e.id)),
          ...(e.builtin ? [] : [tiBtn('trash', 'Delete environment', () => deleteEnv(e), 'icon danger')]))));
      tr.style.setProperty('--ec', e.color || 'var(--line)');
      if (!popup) markLoc(tr, e.id, '');
      if (!popup) dropZone(tr, e.id, null);
      rows.push(tr);
      if (!shut) for (const n of [...names.filter(x => !envs.parents[x]), UNGROUPED]) rows.push(...groupRow(n, e.id));
    }
  } else {
    for (const name of g ? [g] : groupNames().filter(n => !envs.parents[n])) { // a selected group shows only itself, not the others as empty
      rows.push(...groupRow(name, name === UNGROUPED ? (curEnv === 'all' ? 'local' : curEnv) : envOfGroup(name)));
    }
  }
  const deepest = Math.max(0, ...rows.filter(r => r.classList.contains('srow')).map(r => +r.style.getPropertyValue('--d')));
  for (const r of rows) r.style.setProperty('--dmax', deepest);
  return rows;
}
function renderServers() {
  paintOsFilter();
  const q = $('#filter').value.toLowerCase();
  const g = modeGroup();
  const list = arrangeServers(servers
    .filter(s => homeMode !== 'fav' || s.starred)
    .filter(inEnv)
    .filter(s => !g || under(g).includes(groupOf(s)))
    .filter(s => availOk(s))
    .filter(osOk)
    .filter(s => !q || [s.name, s.host, s.username, groupText(s), s.details || '', ...tagsOf(s)].some(x => x.toLowerCase().includes(q)))
    .sort(byStarName));
  $('#countBadge').textContent = `${list.length} server${list.length === 1 ? '' : 's'}`;
  $('#homeTitle').textContent = g || (homeMode === 'fav' ? 'Favorites' : curEnv === 'all' ? 'Servers' : envById(curEnv)?.name || 'Servers');
  const tree = srvView() === 'tree', nested = curEnv === 'all' && !g; // All environments: Environment → Group → Server
  $('#srvTable').classList.toggle('tree', tree);
  $('#srvTable').classList.toggle('nested', nested);
  const shown = srvFields.list(srvView());
  $('#srvTable').dataset.f = shown.join(' ');
  $('#srvTable').classList.toggle('cols', tree && shown.some(f => !['host', 'alerts'].includes(f))); // more than the tree's own: show the titles
  const rows = serverTreeRows(list, { q, g, nested, shut: key => collapsed.has(key), fold: key => { collapsed[collapsed.has(key) ? 'delete' : 'add'](key); saveCollapsed(); renderServers(); } });
  const shownIds = new Set(rows.map(x => x.dataset.sid)); // what is filtered or folded away is no longer picked
  for (const id of srvSel) if (!shownIds.has(id)) srvSel.delete(id);
  $('#serverRows').replaceChildren(...rows);
  paintAvail();
  paintSrvPanel();
  $('#emptyHome').hidden = servers.filter(inEnv).length > 0;
}
// ---- tab row "+" (and Cmd+N): the All Servers tree in a floating popover ----
// Opens at the shown server's group (that server marked); from Home or localhost, at the last group used here (localStorage treeLast).
const treePop = $('#treePop');
const tpOpen = new Set(); // groups unfolded in the popover (its own, not the page's)
let tpFocus = null; // server id marked in the popover
const tpLast = () => { try { return JSON.parse(localStorage.getItem('treeLast')) || {}; } catch { return {}; } };
const tpSave = (group, scroll = treePop.querySelector('.tpbody').scrollTop) => { try { localStorage.setItem('treeLast', JSON.stringify({ group, scroll })); } catch { /* not remembered */ } };
function renderTreePop() {
  const q = treePop.querySelector('.tpq').value.toLowerCase();
  const list = arrangeServers(servers.filter(inEnv)
    .filter(s => !q || [s.name, s.host, s.username, groupText(s), s.details || '', ...tagsOf(s)].some(x => x.toLowerCase().includes(q)))
    .sort(byStarName));
  const nested = curEnv === 'all';
  treePop.querySelector('table').classList.toggle('nested', nested);
  treePop.querySelector('tbody').replaceChildren(...serverTreeRows(list, {
    q, nested,
    shut: key => (key.startsWith('env:') ? false : !tpOpen.has(key)), // environments open, groups folded unless opened
    fold: key => { if (key.startsWith('env:')) return; if (tpOpen.delete(key)) tpSave(''); else { tpOpen.add(key); tpSave(key); } renderTreePop(); },
    popup: (tr, s) => {
      tr.classList.toggle('sel', s.id === tpFocus);
      tr.onclick = async e => { // opens the server; the tree stays open until you click outside it
        if (e.target.closest('button, a')) return;
        tpSave(groupOf(s));
        tpFocus = s.id;
        for (const r of treePop.querySelectorAll('.srow')) r.classList.toggle('sel', r === tr);
        await openServer(s);
        treePop.querySelector('.tpq').focus(); // the new page focuses its terminal: give the keys back to the tree
      };
      tr.ondblclick = null;
      return tr;
    },
  }));
  paintAvail();
  const nb = treePop.querySelector('.tpnew'); // nothing matches: offer to add it, connected and focused once saved
  nb.hidden = list.length > 0;
  nb.textContent = q ? `+ New connection "${treePop.querySelector('.tpq').value.trim()}"` : '+ New connection';
}
treePop.querySelector('.tplocal').onclick = () => { closeTreePop(); openServer(LOCAL_SERVER); };
treePop.querySelector('.tpnew').onclick = () => { const q = treePop.querySelector('.tpq').value.trim(); closeTreePop(); editServer({ host: q }, true); };
function openTreePop() {
  const s = servers.find(x => x.id === shownId && !x.local);
  const last = tpLast();
  tpOpen.clear();
  tpFocus = s?.id || null;
  const group = s ? groupOf(s) : last.group;
  if (group) for (const x of [...above(group), group]) tpOpen.add(x);
  treePop.querySelector('.tpq').value = '';
  const b = $('#treeTab').getBoundingClientRect();
  treePop.style.left = Math.max(8, Math.min(b.left, innerWidth - 480)) + 'px';
  treePop.style.top = b.bottom + 4 + 'px';
  treePop.hidden = false;
  renderTreePop();
  const body = treePop.querySelector('.tpbody');
  const at = (tpFocus && body.querySelector(`.srow[data-sid="${CSS.escape(tpFocus)}"]`)) || (group && [...body.querySelectorAll('.grprow')].find(r => r.dataset.grp === group));
  if (s || !last.scroll) at?.scrollIntoView({ block: 'center' }); else body.scrollTop = last.scroll;
  at?.classList.add('kf');
  treePop.querySelector('.tpq').focus();
}
function closeTreePop() {
  if (treePop.hidden) return;
  if (!tpFocus) tpSave(tpLast().group || ''); // keep the scroll position for the next open from Home
  treePop.hidden = true;
}
const toggleTreePop = () => (treePop.hidden ? openTreePop() : closeTreePop());
$('#treeTab').onclick = toggleTreePop;
$('#treeTab').title = `Open a server (${scCombo('openTree')})`;
treePop.querySelector('.tpq').oninput = renderTreePop;
document.addEventListener('mousedown', e => { if (!treePop.hidden && !e.target.closest('#treePop, #treeTab')) closeTreePop(); }, true);
// Keys: Esc closes; arrows walk the visible rows; Enter opens a server / folds a group.
treePop.addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); return closeTreePop(); }
  const rows = [...treePop.querySelectorAll('.grprow, .srow')], at = rows.findIndex(r => r.classList.contains('kf'));
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const to = rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
    rows[at]?.classList.remove('kf'); to?.classList.add('kf'); to?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && rows[at]) {
    e.preventDefault();
    const grp = rows[at].dataset.grp;
    rows[at].click();
    if (grp) [...treePop.querySelectorAll('.grprow')].find(r => r.dataset.grp === grp)?.classList.add('kf'); // re-rendered: keep the spot
  } else if (e.key === 'Enter' && !treePop.querySelector('.tpnew').hidden) { e.preventDefault(); treePop.querySelector('.tpnew').click(); }
});
// ---- groups: new / rename / delete ----
// Gentle (muted pastel) colors: readable as text tint and as a soft background in both themes.
const GROUP_PALETTE = ['#8fb3d9', '#8fc9a8', '#d9c48f', '#d9a38f', '#d98fa8', '#b39fd9', '#8fcfcf', '#b8c98f',
  '#5b8fd9', '#3fb77a', '#e0b030', '#e07a3f', '#e0527a', '#8a63d2', '#2fb5b5', '#8fb830',
  '#c9c9c9', '#8a8f98', '#a0714f', '#4a5fb0', '#d94f4f', '#e08fd0', '#6fd0a0', '#f0d060'];
// ---- color picker: saturation/brightness surface + hue slider + HEX field, then quick-pick swatches ----
const HEX = /^#[0-9a-f]{6}$/i;
function hexToHsv(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, max ? d / max : 0, max];
}
function hsvToHex(h, s, v) {
  const f = n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return '#' + [f(5), f(3), f(1)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}
// A random color no environment or group has: from the palette (its two grays aside), else any other hue.
function freeColor() {
  const used = new Set([...envs.list.map(e => e.color), ...Object.values(groupColors)].map(c => String(c || '').toLowerCase()));
  const free = GROUP_PALETTE.filter(c => hexToHsv(c)[1] > 0.1 && !used.has(c));
  if (free.length) return free[Math.floor(Math.random() * free.length)];
  let c;
  do c = hsvToHex(Math.random() * 360, 0.4 + Math.random() * 0.3, 0.85); while (used.has(c));
  return c;
}
// initial: a group's/environment's current color ('' = none). onChange(hex | '') on every change.
function colorPicker(initial, onChange, disabled = false) {
  let hex = HEX.test(initial || '') ? initial.toLowerCase() : '';
  let [h, sat, val] = hex ? hexToHsv(hex) : [210, 0.5, 0.85];
  const trigger = el('button', { type: 'button', className: 'cp-trigger', disabled });
  const thumb = el('span', { className: 'cp-thumb' });
  const surface = el('div', { className: 'cp-surface' }, thumb);
  const hue = el('input', { type: 'range', className: 'cp-hue', min: 0, max: 360, step: 1 });
  const field = el('input', { className: 'cp-hex mono', maxLength: 7, placeholder: '#rrggbb', spellcheck: false });
  const swatches = el('div', { className: 'cp-swatches' });
  const panel = el('div', { className: 'cp-panel', hidden: true }, surface, hue,
    el('label', { className: 'cp-hexrow' }, el('small', { textContent: 'HEX' }), field),
    swatches, el('button', { type: 'button', className: 'linkbtn', textContent: '✕ No color', onclick: () => set('', true) }));
  const paint = () => {
    const cur = hex || null;
    surface.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${h} 100% 50%))`;
    thumb.style.left = sat * 100 + '%';
    thumb.style.top = (1 - val) * 100 + '%';
    thumb.style.background = hsvToHex(h, sat, val);
    hue.value = h;
    if (document.activeElement !== field) field.value = hex;
    trigger.replaceChildren(el('span', { className: 'cp-dot' + (cur ? '' : ' none'), style: cur ? `background:${cur}` : '' }),
      el('span', { className: 'mono', textContent: cur || 'No color' }));
    for (const b of swatches.children) b.classList.toggle('on', b.dataset.c === hex);
  };
  const set = (v, fromHex) => {
    hex = v;
    if (v && fromHex) [h, sat, val] = hexToHsv(v);
    paint();
    onChange(hex);
  };
  const fromHsv = () => set(hsvToHex(h, sat, val), false);
  const drag = e => {
    const r = surface.getBoundingClientRect();
    sat = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    val = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    fromHsv();
  };
  surface.onpointerdown = e => { surface.setPointerCapture(e.pointerId); drag(e); surface.onpointermove = drag; };
  surface.onpointerup = () => { surface.onpointermove = null; };
  hue.oninput = () => { h = +hue.value; fromHsv(); };
  field.oninput = () => { const v = field.value.trim().toLowerCase(); if (HEX.test(v)) set(v, true); };
  field.onblur = paint;
  swatches.replaceChildren(...GROUP_PALETTE.map(c => {
    const b = el('button', { type: 'button', className: 'sw', title: c, onclick: () => set(c, true) });
    b.style.background = c;
    b.dataset.c = c;
    return b;
  }));
  trigger.onclick = () => { panel.hidden = !panel.hidden; };
  paint();
  return el('div', { className: 'cpick' }, trigger, panel);
}
const groupColor = g => (g && groupColors[g]) || '';
// Tint an element with a group color (CSS uses --gc); no color = untouched.
const tintGroup = (e, g) => { const c = groupColor(g); e.classList.toggle('gc', !!c); if (c) e.style.setProperty('--gc', c); else e.style.removeProperty('--gc'); return e; };
function editGroup(name = '', env = '', parent = envs.parents[name] || '') {
  const dlg = $('#groupDlg'), f = $('#groupForm');
  // which environment the group is in (team groups stay in Team)
  const gEnv = name ? envOfGroup(name) : env || (curEnv !== 'all' && curEnv !== 'team' ? curEnv : 'local');
  f.elements.env.replaceChildren(...envs.list.filter(e => e.id !== 'team' || gEnv === 'team')
    .map(e => el('option', { value: e.id, textContent: `${envIcon(e)} ${e.name}` })));
  f.elements.env.value = gEnv;
  f.elements.env.disabled = gEnv === 'team';
  // the group it is in: any of the environment's groups, except itself and its own subgroups
  const parents = () => {
    const not = name ? under(name) : [], names = [...new Set([...savedGroups, ...servers.map(s => s.group).filter(Boolean)])].filter(g => envOfGroup(g) === f.elements.env.value);
    f.elements.parent.replaceChildren(el('option', { value: '', textContent: 'None (top level)' }),
      ...groupTree(names, envs.parents).filter(g => !not.includes(g)).map(g => el('option', { value: g, textContent: '\u2003'.repeat(above(g).length) + g })));
    f.elements.parent.value = names.includes(parent) ? parent : '';
  };
  parents();
  f.elements.env.onchange = parents;
  $('#groupTitle').textContent = name ? 'Edit group' : parent ? `New group in ${parent}` : 'New group';
  f.elements.name.value = name;
  const n = servers.filter(s => s.group === name).length;
  const subs = name ? under(name).length - 1 : 0;
  $('#groupInfo').textContent = name ? `${n} server${n === 1 ? '' : 's'}${subs ? ` and ${subs} subgroup${subs === 1 ? '' : 's'}` : ''} in this group.` : '';
  f.querySelector('.gdel').hidden = !name;
  let color = groupColors[name] || '';
  $('#groupColors').replaceChildren(colorPicker(color, c => { color = c; }));
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    try {
      if (dlg.returnValue === 'save') {
        const next = await api.groups.save(name, f.elements.name.value, color, f.elements.env.value, f.elements.parent.value);
        if (!name && f.elements.parent.value && collapsed.delete(f.elements.parent.value)) saveCollapsed(); // show the new subgroup
        if (name && next !== name) {
          if (collapsed.delete(name)) { collapsed.add(next); saveCollapsed(); }
          if (srvOrder['g:' + name]) { srvOrder['g:' + next] = srvOrder['g:' + name]; delete srvOrder['g:' + name]; saveSrvOrder(); }
          if (modeGroup() === name) homeMode = 'group:' + next;
        }
        toast(name ? (next === name ? `Group ${next} saved` : `Group renamed to ${next}`) : `Group ${next} created`);
      } else if (dlg.returnValue === 'delete') {
        return deleteGroup(name);
      } else return;
      await refreshServers();
      if ($('#envDlg').open) envGroupsPane();
    } catch (e) { toast(cleanErr(e), true); }
  }, { once: true });
}
// Delete every server of a group (the group itself stays).
async function deleteGroupServers(name, members) { // name '': the picked servers, not a group
  const mine = members.filter(canEdit);
  if (!mine.length || !await ask({ title: name ? `Delete all servers in "${name}"?` : `Delete ${mine.length} selected server${mine.length === 1 ? '' : 's'}?`, danger: true, ok: `Delete ${mine.length} server${mine.length === 1 ? '' : 's'}`,
    body: `${mine.length} server${mine.length === 1 ? '' : 's'} will be deleted with their saved passwords and host keys${name && under(name).length > 1 ? ', including the ones in its subgroups' : ''}.${name ? ' The group stays.' : ` (${mine.map(s => s.name).slice(0, 8).join(', ')}${mine.length > 8 ? ', …' : ''})`} This cannot be undone.` })) return;
  try {
    for (const s of mine) { if (views.has(s.id)) await closeServer(s.id); await api.servers.delete(s.id); }
    toast(`Deleted ${mine.length} server${mine.length === 1 ? '' : 's'}${name ? ` from ${name}` : ''}`);
  } catch (e) { toast(cleanErr(e), true); }
  await refreshServers();
}
// Delete a group (Edit group dialog, All Servers row button and menu): keep its servers (in the group it was in, or ungrouped) or delete them too. Subgroups stay.
async function deleteGroup(name, why = '') { // why: shown first, when something else asks for it
  const n = servers.filter(s => s.group === name).length, up = envs.parents[name], subs = subGroups(name, envs.parents);
  try {
    // Servers in the group: keep them (ungrouped) or delete them with it.
    const members = servers.filter(s => s.group === name && canEdit(s));
    const opt = (value, text, checked) => el('label', { className: 'row' }, el('input', { type: 'radio', name: 'gdelMode', value, checked }), ' ' + text);
    const choice = n ? el('div', {}, opt('ungroup', `Keep the servers: move them to ${up || UNGROUPED}`, true), opt('delete', `Delete the ${members.length} server${members.length === 1 ? '' : 's'} too (saved password and host key included)`, false)) : null;
    if (!await ask({ title: `Delete group "${name}"?`, danger: true, ok: 'Delete group',
      body: [why, ...(n ? [`The group has ${n} server${n === 1 ? '' : 's'}. What should happen to them?`, choice] : [subs.length ? 'The group has no servers of its own.' : 'The group is empty.']), subs.length && `Its subgroups (${subs.join(', ')}) and their servers stay: they move to ${up || 'the top level'}.`].filter(Boolean) })) return;
    const del = n && choice.querySelector('input:checked').value === 'delete';
    if (del) for (const s of members) { if (views.has(s.id)) await closeServer(s.id); await api.servers.delete(s.id); }
    await api.groups.delete(name);
    if (modeGroup() === name) homeMode = 'all';
    toast(del ? `Group ${name} and its servers deleted` : `Group ${name} deleted`);
    await refreshServers();
    if ($('#envDlg').open) envGroupsPane();
  } catch (e) { toast(cleanErr(e), true); }
}
$('#newGroupBtn').onclick = () => editGroup();
$('#srvNewGroup').onclick = () => editGroup('', curEnv !== 'all' && curEnv !== 'team' ? curEnv : '');

// ---- environment switcher + settings dialog ----
function renderEnvSel() {
  $('#envSel').replaceChildren(el('option', { value: 'all', textContent: '◎ All environments' }),
    ...envs.list.map(e => el('option', { value: e.id, textContent: `${envIcon(e)} ${e.name}` })),
    el('option', { value: '+', textContent: '＋ New environment…' }), el('option', { value: 'yaml', textContent: '＋ From cluster YAML…' }));
  $('#envSel').value = curEnv;
  $('#envEditBtn').title = curEnv === 'all' ? 'Environment settings (Local)' : `Settings: ${envById(curEnv)?.name}`;
}
function setEnv(id) {
  curEnv = id;
  try { localStorage.setItem('curEnv', id); } catch { /* not remembered */ }
  if (modeGroup() && !groupNames().includes(modeGroup())) homeMode = 'all';
  renderEnvSel();
  setMode(homeMode);
  paintReconnect(); // the button follows the environment filter
  syncAvailScope();
}
$('#envSel').onchange = () => { if ($('#envSel').value === '+') { $('#envSel').value = curEnv; editEnv(null); } else if ($('#envSel').value === 'yaml') { $('#envSel').value = curEnv; envFromYaml(); } else setEnv($('#envSel').value); };
$('#envEditBtn').onclick = () => editEnv(curEnv === 'all' ? 'local' : curEnv);

let envEditing = null; // the environment open in #envDlg
function envTab(k) {
  for (const b of $('#envForm').querySelectorAll('.stabs button')) b.classList.toggle('on', b.dataset.tab === k);
  for (const p of $('#envForm').querySelectorAll('.spane')) p.hidden = p.dataset.pane !== k;
}
for (const b of $('#envForm').querySelectorAll('.stabs button')) b.onclick = () => envTab(b.dataset.tab);
function envGroupsPane() {
  const e = envEditing;
  if (!e?.id) {
    $('#envGroups').replaceChildren(el('p', { className: 'muted', textContent: 'Save the environment first, then add groups to it.' }));
    $('#envNewGroup').hidden = true;
    return;
  }
  $('#envNewGroup').hidden = e.id === 'team';
  const names = [...new Set([...savedGroups, ...servers.map(s => s.group).filter(Boolean)])].filter(g => envOfGroup(g) === e.id);
  $('#envGroups').replaceChildren(...(names.length ? groupTree(names, envs.parents).map(g => tintGroup(el('div', { className: 'envgrp', style: `margin-left: ${above(g).length * 20}px` },
    el('span', { textContent: envIcon(e) }), el('b', { className: 'grow', textContent: g }),
    el('span', { className: 'muted', textContent: `${membersOf(g).length} servers` }),
    iconBtn('✎', `Edit group ${g}`, () => editGroup(g))), g))
    : [el('p', { className: 'muted', textContent: 'No groups yet.' })]));
}
function editEnv(id) {
  const e = id ? envById(id) : { id: null, name: '', color: '', vars: {}, shared: false };
  if (!e) return;
  envEditing = e;
  const f = $('#envForm'), ro = !!e.readOnly;
  $('#envTitle').textContent = id ? `${envIcon(e)} ${e.name}` : 'New environment';
  f.elements.name.value = e.id === 'local' ? (e.name === (acctInfo.email || '').split('@')[0] ? '' : e.name) : e.name;
  f.elements.name.placeholder = e.id === 'local' ? (acctInfo.email ? acctInfo.email.split('@')[0] : 'Local') : 'e.g. Production';
  f.elements.name.disabled = e.id === 'team';
  f.elements.name.required = !e.builtin;
  $('#envShareInfo').textContent = e.shared ? '👥 Shared with your team: everyone in the team sees it. Only team admins change it.'
    : e.id === 'local' ? '👤 Your Local environment: your own servers, and the global variables as its parameters. Empty name = your account name.'
      : '👤 Local Environment only. Shared environments will be available soon.';
  $('#envKey').textContent = e.key ? `Use {{name}} in scripts run on this environment's servers, or {{${e.key}.name}} from anywhere.` : 'Use {{name}} in scripts run on this environment\'s servers.';
  f.elements.vars.value = varsText(e.vars);
  f.elements.description.value = e.description || '';
  f.elements.description.disabled = e.id === 'team';
  f.elements.vars.disabled = ro;
  let color = e.color || '';
  $('#envColors').replaceChildren(colorPicker(color, c => { color = c; }, e.id === 'team'));
  f.querySelector('.edel').hidden = !e.id || e.builtin;
  f.querySelector('.esave').hidden = ro;
  envTab('general');
  envGroupsPane();
  const dlg = $('#envDlg');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    try {
      if (dlg.returnValue === 'save') {
        const nid = await api.envs.save({ id: e.id, name: f.elements.name.value, color, description: f.elements.description.value, vars: parseVars(f.elements.vars.value) });
        toast(id ? 'Environment saved' : `Environment ${f.elements.name.value.trim()} created`);
        await refreshServers();
        if (!id) setEnv(nid);
        homeScriptsPanel?.load();
      } else if (dlg.returnValue === 'delete') {
        if (!await confirmDeleteEnv(e)) return;
        await api.envs.delete(e.id);
        toast(`Environment ${e.name} deleted`);
        await refreshServers();
      }
    } catch (err) { toast(cleanErr(err), true); }
  }, { once: true });
}
$('#envNewGroup').onclick = () => editGroup('', envEditing?.id);

$('#collapseAll').onclick = () => { collapsed = new Set([...groupNames(), ...envs.list.map(e => 'env:' + e.id)]); saveCollapsed(); renderServers(); };
const paintViewBtn = () => { for (const b of document.querySelectorAll('#srvView [data-v]')) b.classList.toggle('on', b.dataset.v === srvView()); };
for (const b of document.querySelectorAll('#srvView [data-v]')) b.onclick = () => { try { localStorage.setItem('srvView', b.dataset.v); } catch { /* not remembered */ } paintViewBtn(); renderServers(); };
$('#srvNewServer').onclick = () => $('#addBtn').click();
paintViewBtn();
$('#expandAll').onclick = () => { collapsed.clear(); saveCollapsed(); renderServers(); };

const typeOf = s => (s.type === 'rdp' ? 'rdp' : 'ssh');
const defaultPort = s => (typeOf(s) === 'rdp' ? 3389 : 22);

function connectServer(s) {
  return openServer(s); // RDP entries connect over SSH too; their Desktop button opens RDP
}

const rdpMsg = (s, r) => (r.focused ? `${s.name} is already open in FreeRDP.` : r.client === 'freerdp' ? `Opening ${s.name} in FreeRDP…`
  : `Opening ${s.name} in Windows App…` + (r.copied ? ' Password copied to clipboard (cleared in 45 s).' : '')
    + (r.installing ? ' FreeRDP is installing in the background for next time.' : ''));
async function openRdp(s) {
  try {
    const r = await api.rdp.open(s.id);
    toast(rdpMsg(s, r));
    refreshServers();
  } catch (e) { toast(cleanErr(e), true); }
}

// Desktop button for SSH servers, by the server's OS (unknown until the first connection).
const DESKTOP = {
  windows: ['🖥 RDP', 'Open with Remote Desktop (Windows App, port 3389)'],
  macos: ['🖥 Screen','Open with macOS Screen Sharing (Remote Management must be on)'],
  linux: ['🖥 VNC', 'Open the desktop with Screen Sharing (needs a VNC server on port 5900)'],
  unix: ['🖥 VNC', 'Open the desktop with Screen Sharing (needs a VNC server on port 5900)'],
  '': ['🖥 Desktop', 'Open the remote desktop: RDP for Windows, Screen Sharing for macOS/Linux (detects the OS over SSH)'],
};
let vncPick = ''; // Settings → General → Mac desktop client: chosen program, saved on OK
function paintVnc() {
  $('#settingsForm').elements.vncClient.value = vncPick ? 'custom' : 'default';
  $('#vncHint').textContent = vncPick || (IS_MAC ? '' : 'Uses TigerVNC, RealVNC Viewer or TightVNC when installed. On the Mac, allow VNC viewers to control the screen with a password (Sharing → Screen Sharing).');
}
$('#settingsForm').elements.vncClient.onchange = async e => {
  vncPick = e.target.value === 'custom' ? await api.settings.pickVncViewer() || vncPick : '';
  paintVnc();
};
async function openDesktop(s) {
  if (!s.os) toast(`Detecting the OS of ${s.name}…`);
  try {
    const r = await api.remote.open(s.id);
    toast(r.os === 'windows' ? rdpMsg(s, r) : `Opening the screen of ${s.name}…` +
      (r.copied ? ' Password copied to clipboard (cleared in 45 s).' : ''));
    refreshServers();
  } catch (e) { toast(cleanErr(e), true); }
}

async function toggleStar(s) {
  await api.servers.save({ ...s, starred: !s.starred });
  refreshServers();
}

function editServer(s = {}, connect = false) {
  const f = $('#serverForm');
  $('#serverDlg').dataset.connect = connect ? '1' : ''; // connect: open the saved server's tab right after Save
  f.reset();
  f.elements.id.value = ''; // reset() keeps hidden inputs: a stale id turned "Add" into overwriting the last edited server
  setVmList(null);
  for (const k of ['id', 'name', 'host', 'port', 'username', 'keyPath']) if (s[k] != null) f.elements[k].value = s[k];
  f.elements.type.value = typeOf(s);
  setLoc(formLoc(s));
  f.elements.domain.value = s.domain || '';
  f.elements.sshPort.value = s.sshPort || 22;
  f.elements.userId.replaceChildren(el('option', { value: '', textContent: 'No user selected' }),
    ...users.map(u => el('option', { value: u.id, textContent: `${u.label} (${u.username})` })));
  f.elements.userId.value = s.userId || '';
  const su = users.find(u => u.id === f.elements.userId.value);
  if (su) f.elements.username.value = userText(su);
  syncFormType();
  f.elements.tags.value = (s.tags || []).join(', ');
  f.elements.details.value = s.details || '';
  f.elements.starred.checked = !!s.starred;
  f.elements.probe.checked = !s.noProbe;
  f.elements.muted.checked = !!s.id && isMuted(s.id);
  f.elements.inherit.checked = !!s.autoName;
  f.dataset.multi = '';
  $('#srvTabs').hidden = !!s.id; // adding several is for new servers only
  syncMulti();
  scFill(f.querySelector('.scdd'), s.onConnect?.scriptId || '');
  f.elements.onConnectOnce.checked = !!s.onConnect?.once;
  // Team server, not an admin: shared fields are read-only; the login fields stay editable (saved locally).
  const lock = !canEdit(s);
  $('#serverTeamNote').hidden = !lock;
  for (const k of ['name', 'host', 'port', 'tags', 'details', 'domain', 'sshPort']) f.elements[k].readOnly = lock;
  f.querySelector('.vcFolderBtn').disabled = lock;
  f.elements.inherit.disabled = lock;
  f.elements.type.disabled = lock;
  const showKa = a => {
    const box = $('#serverDlg .kaInt');
    const off = a && !a.on; // Keep alive off in Settings: no server is checked, so the per-server switch does nothing
    f.elements.probe.disabled = !!off;
    box.replaceChildren(a?.on ? `every ${a.intervalSec} s ` : '',
      el('a', { href: '#', textContent: 'change', onclick: async e => { e.preventDefault(); await openSettings(); settingsTab('avail'); } }),
      off ? el('span', { className: 'kadis', textContent: 'Disabled', title: 'Keep alive is off in Settings → Keep alive' }) : '');
  };
  showKa(aiSettings?.avail);
  if (!aiSettings) api.settings.get().then(x => showKa(x?.avail)).catch(() => {}); // settings not opened yet this run
  $('#serverDlg').returnValue = ''; // Esc must not reuse the last 'save'
  $('#serverDlg').showModal();
}

// vCenter → Add as Servers: the Multiple servers form, filled from the VMs. vms: [{ name, host, hostName, windows }]
function setVmList(vms) {
  const f = $('#serverForm'), e = f.elements;
  f.vmList = vms;
  for (const o of f.querySelectorAll('option.vm-only')) o.remove();
  e.hosts.readOnly = !!vms;
  f.querySelector('h3').textContent = vms ? `Add ${vms.length} VMs as servers` : 'Server';
  if (!vms) return;
  e.type.add(new Option('From each VM’s OS', 'auto', false, true));
  e.nameMode.add(new Option('Same as the VM', 'vm', false, true));
  for (const o of [e.type.selectedOptions[0], e.nameMode.selectedOptions[0]]) o.className = 'vm-only';
  e.hosts.value = vms.map(v => v.host).join(', ');
}
function addVmServers(vms, fallbackEnv) {
  editServer({ fallbackEnv });
  setVmList(vms);
  $('#serverForm').dataset.multi = '1';
  $('#srvTabs').hidden = true;
  syncMulti();
  syncFormType();
}
// Saves them. A server already at a VM's address (or name): the user says what happens to all such.
async function saveVmServers(vms, base) {
  const e = $('#serverForm').elements, mode = e.nameMode.value, prefix = e.namePrefix.value.trim() || 'server_';
  const at = v => [v.host, v.hostName, v.name].filter(Boolean).map(h => h.toLowerCase());
  const old = vms.map(v => servers.find(s => at(v).includes(s.host.toLowerCase())));
  const dups = old.filter(Boolean);
  let what = '';
  if (dups.length) {
    const list = el('ul', {}, ...vms.map((v, i) => old[i] && el('li', { textContent: `${v.name} (${v.host}): saved as ${old[i].name}` })).filter(Boolean));
    what = await ask({
      title: dups.length === 1 ? 'This server already exists' : `${dups.length} servers already exist`, body: list,
      ok: 'Keep both', alt: 'Keep original', alt2: 'Replace',
    });
    if (!what) return;
  }
  const ids = [], replaced = new Set();
  let kept = 0;
  for (const [i, v] of vms.entries()) {
    const prev = old[i];
    // team servers are changed only in their own form; two VMs never overwrite the same server
    if (prev && (what === 'alt' || (what === 'alt2' && prev.team))) { kept++; continue; }
    const form = base(), auto = form.type === 'auto', type = auto ? (v.windows ? 'rdp' : 'ssh') : form.type;
    const rec = { ...form, type, port: auto ? (v.windows ? 3389 : 22) : form.port, host: v.host,
      name: mode === 'vm' ? v.name : mode === 'prefix' ? `${prefix}${i + 1}` : v.host, autoName: mode === 'inherit' };
    if (prev && what === 'alt2' && !replaced.has(prev.id)) { // what the form leaves empty stays as it was
      replaced.add(prev.id);
      Object.assign(rec, { id: prev.id, tags: rec.tags.length ? rec.tags : prev.tags, details: rec.details || prev.details,
        starred: rec.starred || prev.starred, keyPath: rec.keyPath || prev.keyPath, onConnect: rec.onConnect || undefined });
    }
    const saved = await api.servers.save(rec);
    if (saved?.id) ids.push(saved.id);
  }
  if (e.muted.checked && ids.length) await setMute(ids, true);
  toast([`Saved ${ids.length} server${ids.length === 1 ? '' : 's'}`, replaced.size && `${replaced.size} replaced`, kept && `${kept} kept as before`].filter(Boolean).join(', '));
}

// ---- Location: the environment / group of the Servers tree a server is in ----
let srvLoc = null; // { env, group, folder }: last clicked in All Servers (folder: a folder row, not a server)
const locKey = (env, group) => `${env}\n${group}`;
const markLoc = (tr, env, group) => {
  tr.dataset.loc = locKey(env, group);
  tr.classList.toggle('locsel', !!srvLoc?.folder && tr.dataset.loc === locKey(srvLoc.env, srvLoc.group));
};
function selectLoc(env, group, folder = true) {
  srvLoc = { env, group, folder };
  for (const tr of document.querySelectorAll('#serverRows tr[data-loc]')) markLoc(tr, ...tr.dataset.loc.split('\n'));
}
const groupExists = g => [...savedGroups, ...servers.map(s => s.group)].includes(g);
const validLoc = l => !!l && (l.group ? groupExists(l.group) : !!envById(l.env) && l.env !== 'team');
const storedLoc = () => { try { return JSON.parse(localStorage.getItem('serverLocation')); } catch { return null; } };
// A saved server: where it is. A given group / environment (a folder's ＋): that. From vCenter: the last location used.
// Otherwise what is selected in the Servers window.
function formLoc(s) {
  const at = (group, env) => ({ group: group || '', env: group ? envOfGroup(group) : env });
  if (s.id) return { group: s.group || '', env: envOfServer(s) };
  const given = s.group != null || s.env != null ? at(s.group, s.env) : null;
  const g = modeGroup();
  const wanted = given || (homeMode === 'vcenter' ? storedLoc() : srvLoc || (g && g !== UNGROUPED ? at(g) : null));
  if (validLoc(wanted)) return at(wanted.group, wanted.env);
  const env = [s.fallbackEnv, curEnv].find(x => x && x !== 'team' && envById(x));
  return { group: '', env: env || 'local' };
}
function setLoc({ group, env }) {
  const f = $('#serverForm'), btn = f.querySelector('.vcFolderBtn');
  f.elements.group.value = group;
  f.elements.env.value = env;
  btn.textContent = group || envById(env)?.name || env;
  btn.title = [envById(env)?.name, ...(group ? [...above(group), group] : [])].join(' / ');
}
const locFavs = new Set((() => { try { return JSON.parse(localStorage.getItem('srvFolderFavs')) || []; } catch { return []; } })());
// The Servers tree as the folder window reads it: root → environments → groups (vms: the servers directly in one).
// A team server stays in Team; a new or own one may join a team group, but not sit ungrouped there.
function locTree(team) {
  const names = groupTree([...new Set([...savedGroups, ...servers.map(s => s.group).filter(Boolean)])], envs.parents);
  const groupNode = g => ({ id: 'g:' + g, name: g, folders: subGroups(g, envs.parents).map(groupNode), vms: servers.filter(s => s.group === g) });
  const envNode = e => ({ id: 'e:' + e.id, name: e.name, folders: names.filter(g => !envs.parents[g] && envOfGroup(g) === e.id).map(groupNode),
    vms: servers.filter(s => !s.group && envOfServer(s) === e.id) });
  const list = envs.list.filter(e => (team ? e.id === 'team' : e.id !== 'team' || names.some(g => envOfGroup(g) === 'team'))).map(envNode);
  return { id: 'root', name: 'Servers', folder: '', folders: list, vms: [] };
}
const allIn = node => [...node.vms, ...node.folders.flatMap(allIn)];
const locOf = v => (v.startsWith('g:') ? { group: v.slice(2), env: envOfGroup(v.slice(2)) } : { group: '', env: v.slice(2) });
$('#serverForm .vcFolderBtn').onclick = () => {
  const f = $('#serverForm').elements, team = f.env.value === 'team' && !!servers.find(s => s.id === f.id.value)?.team;
  const value = f.group.value ? 'g:' + f.group.value : 'e:' + f.env.value;
  const src = {
    key: node => node.id,
    isFav: key => locFavs.has(key),
    toggleFav: key => { if (!locFavs.delete(key)) locFavs.add(key); try { localStorage.setItem('srvFolderFavs', JSON.stringify([...locFavs])); } catch { /* not remembered */ } },
    canAdd: node => node.id !== 'root' && locOf(node.id).env !== 'team', // environments and team groups are made elsewhere
    states: [['', 'Any state'], ['up', '● Has online'], ['down', '● Has offline']],
    has: (node, state) => allIn(node).some(s => avail[s.id] && (avail[s.id].server === 'up') === (state === 'up')),
    counts: node => {
      const c = upDown(allIn(node)), up = allIn(node).filter(s => avail[s.id]?.server === 'up').length, down = allIn(node).filter(s => avail[s.id] && avail[s.id].server !== 'up').length;
      c.replaceChildren(el('span', { className: 'on', textContent: `● ${up}` }), el('span', { className: 'off', textContent: `● ${down}` }));
      return c;
    },
    async create(nodeValue, name) {
      const at = locOf(nodeValue);
      const saved = await api.groups.save('', name, '', at.env, at.group);
      await refreshServers();
      return 'g:' + saved;
    },
  };
  folderWindow({
    src, dc: locTree(team), value, title: 'Location of the server', ok: 'Select',
    canOk: v => !!v && (v !== 'e:team' || team),
    onOk: v => setLoc(locOf(v)),
  });
};
$('#serverDlg').addEventListener('close', () => {
  folderWin?.close();
  const f = $('#serverForm').elements;
  if ($('#serverDlg').returnValue !== 'save') return;
  try { localStorage.setItem('serverLocation', JSON.stringify({ env: f.env.value, group: f.group.value })); } catch { /* not remembered */ }
});
// Scripts for a 'Run script on connect' select; a script deleted since stays listed so saving keeps it.
async function fillScriptSelect(sel, cur, head = [['', 'None']]) {
  sel.scHead = head;
  sel.scList = await api.scripts.list().catch(() => []);
  sel.scCur = cur;
  sel.replaceChildren(); // a fresh fill starts from cur, not the last pick
  filterScriptSelect(sel);
}
// q: text in name, description or tags; tag: one tag. The selected script always stays listed.
function filterScriptSelect(sel, q = '', tag = '') {
  const opt = ([value, textContent]) => el('option', { value, textContent });
  const cur = sel.options.length ? sel.value : sel.scCur, t = q.trim().toLowerCase();
  const hit = x => (!tag || (x.tags || []).includes(tag)) && (!t || [x.name, x.description, ...(x.tags || [])].join(' ').toLowerCase().includes(t));
  const list = sel.scList.filter(x => x.id === cur || hit(x));
  sel.replaceChildren(...sel.scHead.map(opt), ...list.map(x => opt([x.id, x.name])));
  if (cur && !sel.scList.some(x => x.id === cur) && !sel.scHead.some(h => h[0] === cur)) sel.append(opt([cur, '(deleted script)']));
  sel.value = cur;
}
// Server form script dropdown: search + tag filter inside the list (a native <select> popup can't hold them).
// The hidden select keeps the value; the button and list mirror its options.
// Used by the server form and bulk edit.
const scPart = (dd, c) => dd.querySelector(c);
function scPaint(dd) {
  const sel = scPart(dd, 'select');
  scPart(dd, '.scbtn').textContent = sel.selectedOptions[0]?.text || 'None';
  scPart(dd, '.scopts').replaceChildren(...[...sel.options].map(o => el('li', { textContent: o.text, className: o.value === sel.value ? 'on' : '',
    onclick: () => { sel.value = o.value; scOpen(dd, false); } })));
}
function scOpen(dd, on) {
  scPart(dd, '.scpop').hidden = !on;
  scPaint(dd);
  if (on) scPart(dd, '.scq').focus();
}
// Load the scripts and their tags, clear the filters, select cur.
async function scFill(dd, cur, head) {
  scPart(dd, '.scq').value = '';
  scPart(dd, '.scpop').hidden = true;
  const sel = scPart(dd, 'select');
  await fillScriptSelect(sel, cur, head);
  const tags = [...new Set(sel.scList.flatMap(x => x.tags || []))].sort();
  scPart(dd, '.sctag').replaceChildren(el('option', { value: '', textContent: 'All tags' }), ...tags.map(t => el('option', { value: t, textContent: t })));
  scPaint(dd);
}
for (const dd of document.querySelectorAll('dialog .scdd')) {
  const q = scPart(dd, '.scq'), tag = scPart(dd, '.sctag');
  q.oninput = tag.onchange = () => { filterScriptSelect(scPart(dd, 'select'), q.value, tag.value); scPaint(dd); };
  q.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); scPart(dd, '.scopts li:not(.on)')?.click(); } // Enter: the first match (not Save)
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); scOpen(dd, false); } // closes the list, not the dialog
  };
  scPart(dd, '.scbtn').onclick = () => scOpen(dd, scPart(dd, '.scpop').hidden);
  dd.closest('dialog').addEventListener('pointerdown', e => { if (!dd.contains(e.target)) scPart(dd, '.scpop').hidden = true; });
}
const onConnectOf = (id, once) => (id ? { scriptId: id, once: !!once } : null);
// Single / Multiple servers tabs: a list of IPs replaces Name + Host; names follow the chosen scheme.
for (const b of $('#srvTabs').children) b.onclick = () => { $('#serverForm').dataset.multi = b.dataset.tab === 'multi' ? '1' : ''; syncMulti(); };
function syncMulti() {
  const f = $('#serverForm'), on = !!f.dataset.multi;
  for (const b of $('#srvTabs').children) b.classList.toggle('on', (b.dataset.tab === 'multi') === on);
  f.querySelectorAll('.single-only').forEach(x => (x.hidden = on));
  f.querySelectorAll('.multi-only').forEach(x => (x.hidden = !on));
  f.elements.name.disabled = !on && f.elements.inherit.checked; // inherit: named after the host
  f.querySelector('.name-prefix').hidden = !on || f.elements.nameMode.value !== 'prefix';
  f.elements.host.required = !on;
  f.elements.hosts.required = on;
}
$('#serverForm').elements.inherit.onchange = syncMulti;
$('#serverForm').elements.nameMode.onchange = syncMulti;
// Show only the fields that apply; swap the default port when the type changes.
function syncFormType() {
  const f = $('#serverForm');
  const auto = f.elements.type.value === 'auto', vms = f.vmList || []; // auto: SSH or RDP per VM
  const rdp = f.elements.type.value === 'rdp' || (auto && vms.every(v => v.windows));
  const saved = !!f.elements.userId.value;
  f.querySelectorAll('.rdp-only').forEach(x => (x.hidden = !(rdp || (auto && vms.some(v => v.windows)))));
  f.querySelectorAll('.ssh-only').forEach(x => (x.hidden = rdp));
  f.querySelectorAll('.own-cred').forEach(x => (x.hidden = saved));
  f.querySelector('.portLabel').textContent = rdp ? 'RDP port' : 'Port';
  f.querySelector('.saved-user').hidden = !saved;
  f.elements.username.required = !rdp && !saved; // RDP can prompt for the user
  const port = f.elements.port;
  port.closest('label').hidden = auto; // 22 or 3389, by the VM
  if (rdp && port.value === '22') port.value = '3389';
  if (!rdp && port.value === '3389') port.value = '22';
}
$('#serverForm').addEventListener('input', e => { if (e.target.classList.contains('portin')) e.target.value = e.target.value.replace(/\D/g, '').slice(0, 5); }); // port: digits only
$('#serverForm').elements.type.onchange = syncFormType;
$('#serverForm').elements.userId.onchange = syncFormType;
// Username doubles as the saved-user picker: a saved user's text (from the list) links it; anything else is a plain username.
function userText(u) { return `${u.label} (${u.username})`; } // hoisted: renderNav fills the list early
$('#serverForm').elements.username.oninput = () => {
  const f = $('#serverForm'), id = users.find(u => userText(u) === f.elements.username.value)?.id || '';
  if (id !== f.elements.userId.value) { f.elements.userId.value = id; syncFormType(); }
};

$('#serverDlg').addEventListener('close', async () => {
  if ($('#serverDlg').returnValue !== 'save') return;
  const e = $('#serverForm').elements;
  let openId = '';
  const base = () => ({
    type: e.type.value, domain: e.domain.value.trim(), sshPort: e.sshPort.value,
    port: e.port.value, group: e.group.value, env: e.env.value, userId: e.userId.value,
    username: e.userId.value ? '' : e.username.value, keyPath: e.keyPath.value.trim(), password: e.userId.value ? '' : e.password.value,
    tags: e.tags.value.split(',').map(t => t.trim()).filter(Boolean), starred: e.starred.checked,
    details: e.details.value, noProbe: !e.probe.checked, onConnect: onConnectOf(e.onConnect.value, e.onConnectOnce.checked),
  });
  try {
    if ($('#serverForm').vmList) {
      await saveVmServers($('#serverForm').vmList, base);
    } else if ($('#serverForm').dataset.multi && !e.id.value) {
      const hosts = [...new Set(e.hosts.value.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean))].slice(0, 200);
      const mode = e.nameMode.value, prefix = e.namePrefix.value.trim() || 'server_';
      const ids = [];
      for (const [i, host] of hosts.entries()) {
        const saved = await api.servers.save({ ...base(), host,
          name: mode === 'prefix' ? `${prefix}${i + 1}` : host, // 'inherit': the IP until the hostname is known
          autoName: mode === 'inherit' });
        if (saved?.id) ids.push(saved.id);
      }
      if (e.muted.checked && ids.length) await setMute(ids, true);
      toast(`Added ${ids.length} server${ids.length === 1 ? '' : 's'}`);
    } else {
      const prev = servers.find(x => x.id === e.id.value);
      const learned = prev?.autoName && prev.host === e.host.value ? prev.name : e.host.value; // keep the hostname already learned
      const saved = await api.servers.save({ ...base(), id: e.id.value || undefined, host: e.host.value,
        name: e.inherit.checked ? learned : e.name.value, autoName: e.inherit.checked }); // inherit: the IP is the temporary name
      if (saved?.id && e.muted.checked !== isMuted(saved.id)) await setMute([saved.id], e.muted.checked);
      if (saved?.id && $('#serverDlg').dataset.connect) openId = saved.id;
    }
  } catch (err) { toast(`Save failed: ${cleanErr(err)}`, true); }
  await refreshServers();
  document.dispatchEvent(new Event('servers-saved')); // Parallels page: check a server added from there
  const s = openId && servers.find(x => x.id === openId);
  if (s) openServer(s); // shows and focuses the new tab, then connects
});

// Bulk edit: settings every server of a group / environment can share. A field left on 'keep' (or unchanged) is not touched.
let bulkList = [], bulkInit = {};
async function bulkEdit(title, list) {
  if (!list.length) return toast('No servers to edit', true);
  bulkList = list;
  const f = $('#bulkForm'), e = f.elements;
  const same = get => { const v = list.map(get); return v.every(x => JSON.stringify(x) === JSON.stringify(v[0])) ? v[0] : undefined; };
  const keep = v => el('option', { value: 'keep', textContent: v === undefined ? 'Mixed (keep)' : 'Keep' });
  const opts = (sel, pairs, common) => { sel.replaceChildren(keep(common), ...pairs.map(([value, textContent]) => el('option', { value, textContent }))); sel.value = common === undefined ? 'keep' : String(common); };
  const tri = (sel, common) => opts(sel, [['true', 'On'], ['false', 'Off']], common);
  const login = same(x => { const u = users.find(y => y.id === x.userId); return u ? userText(u) : x.username || ''; });
  e.login.value = login || '';
  e.login.placeholder = login === undefined ? 'Mixed (keep)' : 'blank = keep';
  e.password.value = '';
  syncBulkPw();
  tri(e.probe, same(x => !x.noProbe));
  const kaOff = (aiSettings || await api.settings.get().catch(() => null))?.avail?.on === false; // off in Settings: the per-server choice does nothing
  e.probe.disabled = kaOff;
  $('#bulkForm .kadis').hidden = !kaOff;
  tri(e.muted, same(x => isMuted(x.id)));
  tri(e.inherit, same(x => !!x.autoName));
  tri(e.onConnectOnce, same(x => !!x.onConnect?.once));
  const sc = same(x => x.onConnect?.scriptId || '');
  await scFill($('#bulkForm .scdd'), sc === undefined ? 'keep' : sc, [['keep', sc === undefined ? 'Mixed (keep)' : 'Keep'], ['', 'None']]);
  const common = list.map(x => x.tags || []).reduce((a, t) => a.filter(y => t.includes(y)));
  e.tags.value = common.join(', ');
  bulkInit = Object.fromEntries([...e].filter(x => x.name).map(x => [x.name, x.value]));
  const locked = list.filter(x => !canEdit(x)).length;
  $('#bulkTitle').textContent = `Edit ${title} servers (bulk)`;
  $('#bulkInfo').textContent = `${list.length} server${list.length === 1 ? '' : 's'}.` + (locked ? ` ${locked} team server${locked === 1 ? '' : 's'}: inherit host name and tags are kept.` : '');
  $('#bulkDlg').returnValue = '';
  $('#bulkDlg').showModal();
}
$('#bulkDlg').addEventListener('close', async () => {
  if ($('#bulkDlg').returnValue !== 'save') return;
  const e = $('#bulkForm').elements;
  const ch = k => e[k].value !== 'keep' && e[k].value !== bulkInit[k]; // changed by the user
  const tagsOf = v => v.split(',').map(t => t.trim()).filter(Boolean);
  const oldTags = tagsOf(bulkInit.tags), newTags = tagsOf(e.tags.value);
  let n = 0;
  try {
    for (const s of bulkList) {
      const own = canEdit(s), r = { ...s };
      if (e.login.value.trim() && e.login.value !== bulkInit.login) { // a saved user's text links it; anything else is a typed username
        const u = users.find(y => userText(y) === e.login.value);
        r.userId = u ? u.id : ''; if (!u) r.username = e.login.value.trim();
      }
      if (ch('probe')) r.noProbe = e.probe.value !== 'true';
      if (own && ch('inherit')) { r.autoName = e.inherit.value === 'true'; if (r.autoName && !s.autoName) r.name = s.host; } // the IP until the hostname is known
      if (ch('onConnect') || ch('onConnectOnce')) {
        const id = e.onConnect.value === 'keep' ? s.onConnect?.scriptId : e.onConnect.value;
        r.onConnect = onConnectOf(id, e.onConnectOnce.value === 'keep' ? s.onConnect?.once : e.onConnectOnce.value === 'true');
      }
      if (e.password.value && !r.userId) r.password = e.password.value; // saved users keep their own password
      if (own && e.tags.value !== bulkInit.tags) r.tags = [...new Set([...(s.tags || []).filter(t => !oldTags.includes(t)), ...newTags])];
      if (Object.keys(r).some(k => r[k] !== s[k])) { await api.servers.save(r); n++; }
    }
    if (ch('muted')) await setMute(bulkList.map(s => s.id), e.muted.value === 'true');
    toast(n || ch('muted') ? `Updated ${ch('muted') ? bulkList.length : n} server${(ch('muted') ? bulkList.length : n) === 1 ? '' : 's'}` : 'Nothing changed');
  } catch (err) { toast(`Bulk edit failed: ${cleanErr(err)}`, true); }
  refreshServers();
});
// A saved user brings its password: the field shows only for a typed username (or blank = each server's own).
function syncBulkPw() {
  const e = $('#bulkForm').elements;
  $('#bulkForm .bulk-pw').hidden = users.some(u => userText(u) === e.login.value);
}
$('#bulkForm').elements.login.oninput = syncBulkPw;
const envMenu = async x => ({ tabs: () => newTabGroupFromEnv(x), bulk: () => bulkEdit(x.name, servers.filter(s => envOfServer(s) === x.id)), edit: () => editEnv(x.id) })[await api.menu(menuOrder([
  { id: 'tabs', label: 'Open as a tab group…', enabled: serversOfEnv(x).length > 0 },
  { sep: true },
  { id: 'bulk', label: 'Edit Environment Servers (bulk)…', enabled: idsOfEnv(x.id).length > 0 },
  { id: 'edit', label: 'Edit environment…' },
]))]?.();

async function deleteServer(s) {
  if (!confirm(`Delete ${s.name}? Its saved password and host key are removed too.`)) return;
  if (views.has(s.id)) await closeServer(s.id);
  await api.servers.delete(s.id);
  refreshServers();
}

$('#addBtn').onclick = () => editServer(); // location: see formLoc
$('#filter').oninput = renderServers;
$('#availFilter').onchange = renderServers;
// Colored filter (a native <select> popup ignores option colors on macOS): the hidden select keeps the value.
function coloredFilter(sel, OPTS, title) {
  const label = v => OPTS.find(o => o[0] === v) || OPTS[0];
  const btn = el('button', { type: 'button', className: 'afbtn', title });
  const menu = el('div', { className: 'afmenu', hidden: true });
  const wrap = el('div', { className: 'afilter' }, btn, menu);
  const item = (o, cls) => [el('span', { className: 'afdot ' + o[2] }), el('span', { className: 'aft ' + o[2], textContent: o[1] }), ...(cls ? [el('span', { className: 'afcar', textContent: '▾' })] : [])];
  const paint = () => { btn.replaceChildren(...item(label(sel.value), true)); btn.className = 'afbtn ' + label(sel.value)[2]; };
  const fill = () => menu.replaceChildren(...OPTS.map(o => el('button', { type: 'button', className: 'afopt', onclick: () => {
    sel.value = o[0]; menu.hidden = true; paint(); sel.dispatchEvent(new Event('change'));
  } }, ...item(o))));
  fill();
  btn.onclick = e => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  document.addEventListener('click', () => { menu.hidden = true; });
  sel.before(wrap);
  paint();
  // new option list (e.g. the OS filter follows the servers); a value no longer listed falls back to the first option
  return next => {
    OPTS = next;
    sel.replaceChildren(...OPTS.map(o => el('option', { value: o[0], textContent: o[1] })));
    sel.value = label(sel.dataset.v ?? sel.value)[0];
    fill(); paint();
  };
}
coloredFilter($('#availFilter'), [['all', 'All states', ''], ['up', 'Available', 'up'], ['down', 'Not available', 'down'], ['none', 'Not checked', 'none']], 'Filter by availability (State column)');
coloredFilter($('#bcastFilter'), [['all', 'All states', ''], ['up', 'Connected', 'up'], ['down', 'Not connected', 'down']], 'Filter the terminals by connection state');
$('#navAll').onclick = () => setMode('all');
$('#navFav').onclick = () => setMode('fav');
$('#navUsers').onclick = () => setMode('users');
$('#navDeploy').onclick = () => setMode('deploy');
$('#navApps').onclick = () => setMode('apps');
$('#navScripts').onclick = () => setMode('scripts');
$('#navBcast').onclick = () => setMode('bcast');
$('#navVcenter').onclick = () => setMode('vcenter');
$('#navPrl').onclick = () => setMode('parallels');
$('#navEnvs').onclick = () => setMode('envs');

// ---- users (saved credentials) ----
function renderUsers() {
  $('#usersBadge').textContent = `${users.length} user${users.length === 1 ? '' : 's'}`;
  $('#emptyUsers').hidden = users.length > 0;
  $('#userRows').replaceChildren(...users.map(u => {
    const usedBy = servers.filter(x => x.userId === u.id).map(x => x.name);
    return el('tr', {},
      el('td', {}, el('b', { textContent: u.label })),
      el('td', { className: 'mono', textContent: u.username }),
      el('td', {}, ...[u.hasPassword && 'Password', u.keyPath && 'Key'].filter(Boolean).map(t => el('span', { className: 'tag', textContent: t })),
        !u.hasPassword && !u.keyPath ? el('span', { className: 'muted', textContent: 'SSH agent / prompt' }) : null),
      el('td', { className: 'muted ub' }, el('div', {},
        el('span', { className: 'ublist', textContent: usedBy.join(', ') || '—', title: usedBy.join('\n') }),
        el('a', { href: '#', className: 'ubmore', hidden: true, onclick: e => { e.preventDefault(); const td = e.target.closest('td'); td.classList.toggle('open'); e.target.textContent = td.classList.contains('open') ? 'less' : 'more'; } }))),
      el('td', { className: 'r actions' },
        iconBtn('✎', 'Edit', () => editUser(u)),
        iconBtn('🗑', 'Delete', () => deleteUser(u, usedBy), 'icon danger')));
  }));
  requestAnimationFrame(paintUsedBy);
}
// "Used by" stays on one line; "more" shows only when the list doesn't fit, and expands the row ("less" folds it back).
function paintUsedBy() {
  for (const td of document.querySelectorAll('#userRows td.ub')) {
    const l = td.querySelector('.ublist'), m = td.querySelector('.ubmore');
    if (td.classList.contains('open')) { m.hidden = false; m.textContent = 'less'; continue; }
    m.textContent = 'more';
    m.hidden = l.scrollWidth <= l.clientWidth;
  }
}
new ResizeObserver(() => paintUsedBy()).observe($('#userRows')); // also fires when the Users page is shown

function editUser(u = {}) {
  const f = $('#userForm');
  f.reset();
  for (const k of ['id', 'label', 'username', 'keyPath']) f.elements[k].value = u[k] || '';
  f.elements.password.placeholder = u.hasPassword ? 'leave blank to keep the saved one' : 'optional';
  f.elements.clearPassword.parentElement.hidden = !u.hasPassword;
  $('#userDlg').returnValue = '';
  $('#userDlg').showModal();
}
$('#userDlg').addEventListener('close', async () => {
  if ($('#userDlg').returnValue !== 'save') return;
  const e = $('#userForm').elements;
  try {
    await api.users.save({
      id: e.id.value || undefined, label: e.label.value, username: e.username.value,
      password: e.password.value, keyPath: e.keyPath.value, clearPassword: e.clearPassword.checked,
    });
  } catch (err) { toast(cleanErr(err), true); }
  refreshServers();
});
async function deleteUser(u, usedBy) {
  const msg = usedBy.length
    ? `Delete user "${u.label}"? ${usedBy.length} server(s) use it (${usedBy.join(', ')}) and will need their own login.`
    : `Delete user "${u.label}"?`;
  if (!confirm(msg)) return;
  await api.users.delete(u.id);
  refreshServers();
}
$('#addUserBtn').onclick = () => editUser();

// ================= theme =================
// ponytail: theme lives in localStorage (per-machine UI preference); falls back to System if storage is unavailable.
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const allTerms = new Map(); // every xterm -> its refit, so a theme/appearance change restyles open sessions too
const getThemePref = () => { try { return localStorage.getItem('theme') || 'system'; } catch { return 'system'; } };
const isLight = () => document.documentElement.dataset.theme === 'light';
// Settings → Appearance. ponytail: per-machine like the theme (localStorage); '' color = follow light/dark theme.
const APPEAR_DEF = { termBg: '', termFg: '', termSize: 13, logSame: true, logBg: '', logFg: '', logSize: 12, cursor: 'arrow' };
const getAppear = () => { try { return { ...APPEAR_DEF, ...JSON.parse(localStorage.getItem('appearance') || '{}') }; } catch { return { ...APPEAR_DEF }; } };
let appear = getAppear();
const MINI_FONT = 5; // Broadcast minimized panes keep their tiny font
const termBase = () => (isLight()
  ? { background: '#ffffff', foreground: '#1d2127', cursor: '#1a9a3a', cursorAccent: '#ffffff', selectionBackground: '#1a9a3a40' }
  : { background: '#0b0d10', foreground: '#e3e6eb', cursor: '#3ddc5f', cursorAccent: '#0b0d10', selectionBackground: '#3ddc5f55' });
const termTheme = () => {
  const t = termBase();
  if (appear.termBg) t.background = t.cursorAccent = appear.termBg;
  if (appear.termFg) t.foreground = appear.termFg;
  return t;
};
function applyTheme() {
  const pref = getThemePref();
  document.documentElement.dataset.theme = pref === 'system' ? (darkMq.matches ? 'dark' : 'light') : pref;
  const tt = termTheme(), s = document.documentElement.style;
  s.setProperty('--clk', { finger: 'pointer', hand: 'grab' }[appear.cursor] || 'default'); // All Servers rows (Settings → Appearance → Mouse shape)
  // Logs: "Same as terminal" copies the terminal's actual look, defaults included.
  const [bg, fg, size] = appear.logSame ? [tt.background, tt.foreground, appear.termSize] : [appear.logBg, appear.logFg, appear.logSize];
  bg ? s.setProperty('--log-bg', bg) : s.removeProperty('--log-bg');
  fg ? s.setProperty('--log-fg', fg) : s.removeProperty('--log-fg');
  s.setProperty('--log-size', size + 'px');
  for (const [term, refit] of allTerms) {
    if (!term.element?.isConnected) { allTerms.delete(term); continue; } // disposed / closed
    term.options.theme = tt;
    if (term.options.fontSize !== MINI_FONT && term.options.fontSize !== appear.termSize) { term.options.fontSize = appear.termSize; refit(); }
  }
}
darkMq.addEventListener('change', applyTheme);
applyTheme();

// ================= settings =================
// MCP switch (AI tab): applies at once, not on Save.
async function paintMcp() {
  const m = await api.mcp.get();
  $('#mcpOn').checked = m.on;
  $('#mcpStatus').textContent = !m.on ? 'Off.' : m.error ? `Not running: ${m.error}.` : `Listening on ${m.url} (this computer only).`;
  $('#mcpCopy').hidden = !m.on;
  $('#mcpRun').checked = m.run;
  $('#mcpRunRow').hidden = !m.on;
}
$('#mcpOn').onchange = $('#mcpRun').onchange = async () => { await api.mcp.set($('#mcpOn').checked, $('#mcpRun').checked); setTimeout(paintMcp, 200); }; // a busy port reports just after the call
$('#mcpCopy').onclick = async () => { await api.mcp.copyCommand(); toast('Command copied. It contains the access token: paste it only into your own terminal.'); };
let aiSettings = null; // last settings:get, so switching provider in the dialog shows that provider's state
function showProvider(p) {
  const f = $('#settingsForm').elements;
  const d = aiSettings.providers[p];
  $('#keyLabel').textContent = `${d.label} API key`;
  $('#keyStatus').textContent = d.fromEnv ? `Using ${d.env} from the environment (it overrides a saved key).`
    : d.hasKey ? 'A key is saved for this provider (encrypted in Keychain).'
    : d.cli ? 'Runs the Cursor CLI (cursor-agent) on this Mac. Key optional: without one it uses your `cursor-agent login`.'
    : 'No key for this provider — Ask AI is disabled until you add one.';
  f.clearKey.parentElement.hidden = !d.hasKey || d.fromEnv;
  f.clearKey.checked = false;
  f.apiKey.value = '';
  $('#aiModelList').replaceChildren(...d.models.map(value => el('option', { value })));
  f.aiModel.value = d.model;
  aiMsg('');
}
async function openSettings(focusKey = false) {
  [aiSettings] = await Promise.all([api.settings.get(), loadAcct()]);
  renderAccount();
  const f = $('#settingsForm');
  f.reset();
  f.elements.theme.value = getThemePref();
  f.elements.autoUpdate.checked = aiSettings.autoUpdate;
  f.elements.updateEvery.value = aiSettings.updateEvery;
  f.elements.updPopup.checked = aiSettings.updateNotify.popup;
  f.elements.updFooter.checked = aiSettings.updateNotify.footer;
  f.elements.logToFile.checked = aiSettings.logToFile;
  f.elements.logDir.value = aiSettings.logDir;
  f.elements.logMaxMB.value = aiSettings.logMaxMB;
  f.elements.logKeep.value = aiSettings.logKeep;
  f.elements.actMaxDays.value = aiSettings.actMaxDays;
  f.elements.actMaxMB.value = aiSettings.actMaxMB;
  f.elements.availOn.checked = aiSettings.avail.on;
  f.elements.availSec.value = aiSettings.avail.intervalSec;
  f.elements.availApp.checked = aiSettings.avail.notifyApp;
  f.elements.availOs.checked = aiSettings.avail.notifyOs;
  f.elements.availEnv.checked = aiSettings.avail.followEnv;
  f.elements.availAwake.value = aiSettings.avail.awakeMin;
  paintMcp();
  paintKa();
  f.elements.notify.checked = notifyOn();
  f.elements.defaultPanel.value = defaultPanel();
  f.elements.invView.value = invView();
  f.elements.invStart.value = invStart();
  f.elements.invRefresh.value = String(invRefresh());
  f.elements.restoreTabs.checked = restoreTabsOn();
  const lh = localPolicy();
  f.elements.lhBy.value = lh.by; f.elements.lhCount.value = lh.count; f.elements.lhDays.value = lh.days;
  paintLh();
  const vh = aiSettings.vcHist;
  f.elements.vcHistOn.checked = vh.on; f.elements.vcHistBy.value = vh.by; f.elements.vcHistCount.value = vh.count; f.elements.vcHistDays.value = vh.days;
  paintVcHist();
  f.elements.termTimes.value = termTimes();
  f.elements.fmClick.value = fmSingleClick() ? 'single' : 'double';
  f.elements.upPerms.value = uploadPerms(); $('#upPermsRow').hidden = IS_WIN;
  f.elements.rdpClient.value = aiSettings.rdp.client;
  $('#rdpHint').textContent = aiSettings.rdp.installing ? 'FreeRDP is installing in the background…'
    : aiSettings.rdp.installed ? 'FreeRDP is installed (Homebrew).'
    : aiSettings.rdp.brew ? 'Choosing FreeRDP installs it with Homebrew in the background (a few minutes).'
    : 'FreeRDP needs Homebrew (brew.sh), then: brew install freerdp';
  vncPick = aiSettings.vncViewer;
  f.elements.vncClient.options[0].textContent = IS_MAC ? 'Screen Sharing (built in)' : 'Automatic';
  paintVnc();
  for (const id of MENU_ITEMS) f.elements['menu_' + id].checked = !menuHidden().includes(id);
  f.elements.menuStart.value = menuPref('menuStart') || (menuPref('sideFolded') === '1' ? 'folded' : 'open');
  f.elements.menuAuto.checked = menuAutoOn();
  f.elements.menuAutoSec.value = menuAutoSec();
  f.elements.navMode.value = navMode();
  f.elements.navBg.checked = navBgOn();
  f.elements.navBg.disabled = navMode() !== 'tree';
  fillAppear(f.elements, appear);
  paintUpdUi();
  f.elements.aiProvider.replaceChildren(...Object.entries(aiSettings.providers)
    .map(([value, d]) => el('option', { value, textContent: d.label + (d.hasKey ? '  ✓' : '') })));
  f.elements.aiProvider.value = aiSettings.aiProvider;
  showProvider(aiSettings.aiProvider);
  f.elements.aiOn.checked = aiOn();
  $('#aiOpts').hidden = !aiOn();
  settingsTab(focusKey ? 'ai' : 'general');
  $('#settingsDlg').returnValue = '';
  $('#settingsDlg').showModal();
  if (focusKey) f.elements.apiKey.focus();
}
// ---- Settings → Terminal ----
function paintLh() {
  const f = $('#settingsForm'), days = f.elements.lhBy.value === 'days';
  f.querySelector('.lhDays').hidden = !days; f.querySelector('.lhCount').hidden = days;
}
$('#settingsForm').elements.lhBy.onchange = paintLh;
// ---- Settings → vCenter ----
function paintVcHist() {
  const f = $('#settingsForm').elements, days = f.vcHistBy.value === 'days';
  f.vcHistDays.hidden = !days; f.vcHistCount.hidden = days;
}
$('#settingsForm').elements.vcHistBy.onchange = paintVcHist;
for (const k of ['lhCount', 'lhDays', 'vcHistCount', 'vcHistDays', 'menuAutoSec']) $('#settingsForm').elements[k].onchange = e => { // whole numbers in range: a bad value on a hidden tab would block Save
  const i = e.currentTarget; i.value = Math.min(i.max, Math.max(1, Math.floor(i.value) || 1));
};
$('#lhClear').onclick = async () => {
  if (!await ask({ title: 'Clear localhost history?', ok: 'Clear', danger: true, body: 'Every saved localhost command is deleted. This cannot be undone. Your shell’s own history file is not touched.' })) return;
  clearLocalHist(); toast('Localhost history cleared');
};
// ---- Settings → Keyboard ----
function renderKeys() {
  const kbd = combo => el('span', { className: 'kbds' }, ...combo.split('+').map(k => el('kbd', { textContent: k === '#' ? '1–9' : IS_MAC && k === 'Backspace' ? 'Delete' : k })));
  $('#keysBox').replaceChildren(...SHORTCUTS.map(sc => {
    const btn = el('button', { type: 'button', className: 'kbtn', title: 'Click, then press the new keys' }, kbd(scCombo(sc.id)));
    btn.onclick = () => recordKey(sc, btn);
    return el('div', { className: 'krow' },
      el('div', { className: 'klabel' }, el('b', { textContent: sc.label }), sc.note ? el('small', { className: 'muted', textContent: sc.note }) : null),
      btn,
      el('button', { type: 'button', className: 'sm', textContent: 'Reset', title: `Back to ${sc.def}`, hidden: scCombo(sc.id) === sc.def, onclick: () => { scSet(sc.id, ''); renderKeys(); } }));
  }));
}
function recordKey(sc, btn) {
  const msg = t => { $('#keysMsg').textContent = t; };
  btn.replaceChildren(el('span', { className: 'muted', textContent: 'Press the keys…' }));
  scRecording = true;
  const done = () => { scRecording = false; document.removeEventListener('keydown', onKey, true); renderKeys(); };
  function onKey(e) {
    e.preventDefault(); e.stopPropagation(); // Esc must not close the dialog while recording
    if (e.key === 'Escape') return done();
    let c = comboOf(e);
    if (!c) return; // only a modifier so far
    if (!(e.ctrlKey || e.altKey || e.metaKey)) return msg('Include Ctrl, Alt or Cmd, e.g. Ctrl+Tab.');
    if (sc.digit) {
      if (!/^\d$/.test(c.slice(-1)) || c.slice(-1) === '0') return msg('Press a modifier plus a number key (1–9), e.g. Cmd+1.');
      c = c.slice(0, -1) + '#';
    }
    const clash = SHORTCUTS.find(o => o.id !== sc.id && scCombo(o.id) === c);
    if (clash) return msg(`${c.replace('#', '1–9')} is already used by "${clash.label}".`);
    scSet(sc.id, c);
    msg('Saved.');
    done();
  }
  document.addEventListener('keydown', onKey, true);
}
$('#keysReset').onclick = () => { try { localStorage.removeItem('shortcuts'); } catch { /* ignore */ } renderKeys(); };
$('#settingsDlg').addEventListener('close', () => { scRecording = false; });
// Settings → Keep alive: the switch turns everything below it on / off; turning it off asks first (unless "Don't show again").
function paintKa() {
  const on = $('#settingsForm').elements.availOn.checked;
  $('#kaDeps').classList.toggle('kaoff', !on);
  for (const x of $('#kaDeps').querySelectorAll('input, select')) x.disabled = !on;
  $('#settingsForm .kaState').textContent = on ? 'Enabled' : 'Disabled';
}
$('#settingsForm').elements.availOn.onchange = async e => {
  const t = e.currentTarget;
  if (!t.checked && localStorage.getItem('kaOffNoAsk') !== '1') {
    const again = el('input', { type: 'checkbox' });
    const ok = await ask({ title: 'Turn off Keep alive?', ok: 'Disable', danger: true, body: [
      el('div', { className: 'kawarn' },
        el('b', { textContent: 'All keep alive and applications checks will be disabled.' }),
        el('small', { className: 'muted', textContent: 'Server states then come only from your own connects. Application checks run only while you are connected to a server.' })),
      el('label', { className: 'row kaagain' }, again, " Don't show this message again")] });
    if (!ok) t.checked = true;
    else if (again.checked) localStorage.setItem('kaOffNoAsk', '1');
  }
  paintKa();
};
function settingsTab(k) {
  if (k === 'keys') renderKeys();
  for (const b of document.querySelectorAll('#settingsForm .stabs button')) b.classList.toggle('on', b.dataset.tab === k);
  for (const p of document.querySelectorAll('#settingsForm .spane')) p.hidden = p.dataset.pane !== k;
}
for (const b of document.querySelectorAll('#settingsForm .stabs button')) b.onclick = () => settingsTab(b.dataset.tab);
// Settings → Upgrades: the interval and notice choices only matter while checking is on; the hint says what will happen.
function paintUpdUi() {
  const f = $('#settingsForm'), on = f.elements.autoUpdate.checked;
  f.elements.updateEvery.disabled = f.elements.updPopup.disabled = f.elements.updFooter.disabled = !on;
  const when = { '12h': 'every 12 hours', '24h': 'every 24 hours', start: 'each time it starts' }[f.elements.updateEvery.value];
  $('#updCur').textContent = aiSettings.version;
  $('#updLatest').textContent = aiSettings.latestVersion || 'not checked yet';
  $('#updHint').textContent = on ? `The application will automatically check for updates ${when}.` : 'Automatic checks are off. Check now still checks on demand.';
}
$('#updCheck').onclick = async () => {
  const b = $('#updCheck'); b.disabled = true;
  try { aiSettings.latestVersion = await api.update.check() || aiSettings.latestVersion; paintUpdUi(); } finally { b.disabled = false; }
};
$('#settingsForm').elements.autoUpdate.onchange = paintUpdUi;
$('#settingsForm').elements.updateEvery.onchange = paintUpdUi;
$('#settingsForm').elements.aiProvider.onchange = e => showProvider(e.target.value);
$('#settingsForm').elements.navMode.onchange = e => { $('#settingsForm').elements.navBg.disabled = e.target.value !== 'tree'; };
$('#logPick').onclick = async () => {
  const dir = await api.settings.pickLogDir($('#settingsForm').elements.logDir.value);
  if (dir) $('#settingsForm').elements.logDir.value = dir;
};
document.querySelectorAll('.keyPick').forEach(b => (b.onclick = async () => {
  const inp = b.closest('label').querySelector('input[name=keyPath]');
  const p = await api.settings.pickKeyFile(inp.value);
  if (p) inp.value = p;
}));
$('#logOpen').onclick = () => api.log.openFolder();
$('#actClear').onclick = async () => {
  if (!confirm('Delete every Action Log entry? This cannot be undone.')) return;
  await api.actions.clear(); toast('Action Log cleared');
};
$('#logClear').onclick = async () => { await api.log.clearFile(); toast('Log file cleared'); };
$('#logConsole').onclick = () => api.log.openConsole();
$('#settingsBtn').onclick = () => openSettings();
$('#ftSettings').onclick = () => openSettings();
api.ui.onSettings(() => openSettings());
api.ui.onServersChanged(() => refreshServers()); // e.g. a server took its hostname as its name
// Log Console docked to an edge: the page leaves room for it.
api.ui.onDock(d => { const s = document.documentElement.style; s.setProperty('--dock-r', `${d.r || 0}px`); s.setProperty('--dock-b', `${d.b || 0}px`); });
$('#consoleBtn').onclick = () => api.log.openConsole();
$('#ftConsole').onclick = () => api.log.toggleConsole();

// ---- Settings → Account / Team (buttons act right away; they are not part of Save) ----
async function acctAction(btn, fn, okMsg) {
  btn.disabled = true;
  try { const r = await fn(); if (r?.signedIn !== undefined) acctInfo = r; if (okMsg) toast(okMsg); }
  catch (e) { toast(cleanErr(e), true); }
  finally { btn.disabled = false; renderAccount(); paintAcct(); devFlags(); }
}
function renderAccount() {
  const a = acctInfo;
  const btn = (text, fn, cls = '') => el('button', { type: 'button', className: cls, textContent: text, onclick: e => fn(e.currentTarget) });
  $('#acctBox').replaceChildren(...(!a.configured
    ? [el('p', { textContent: 'Google sign-in is not set up in this build of EranTerm.' }),
      btn('How to set it up', () => api.help.manual('team-setup'))]
    : !a.signedIn
      ? [el('p', { textContent: 'Sign in with your Google account to back up your configuration to your Google Drive and use it on other computers.' }),
        btn('Sign in with Google', b => acctAction(b, async () => { toast('Finish signing in in your browser…'); return api.account.signIn(); }, 'Signed in'), 'primary')]
      : [el('p', { className: 'acctwho' }, 'Signed in as ', el('b', { textContent: a.email }),
        btn('Sign out', b => { if (confirm('Sign out? Your servers and settings stay on this computer; team items are hidden until you sign in again.')) acctAction(b, () => api.account.signOut(), 'Signed out'); })),
        el('p', { className: 'hint', textContent: a.lastSyncAt ? `Last backup to your Google Drive: ${new Date(a.lastSyncAt).toLocaleString()}${a.pending ? ' · changes waiting to upload' : ''}` : 'Not backed up yet.' }),
        backupOptions(a),
        el('span', { className: 'modelrow' },
          btn('Backup now', b => acctAction(b, () => api.account.backupNow(), 'Backed up')),
          btn('Restore from backup', b => { if (confirm('Restore from backup? This replaces the servers, users, scripts, deployments, applications and settings on this computer with the copy saved in your Google Drive. Passwords and keys stay as they are.')) acctAction(b, () => api.account.restore(), 'Restored from backup'); }),
          btn('See current backup', b => showBackup(b)))]));
  renderTeam();
}
// Automatic backup choices: apply right away (they are not part of Save).
function backupOptions(a) {
  const b = { ...a.backup };
  const onChange = el('input', { type: 'checkbox', checked: b.onChange });
  const periodic = el('input', { type: 'checkbox', checked: b.periodic });
  const every = el('select', { disabled: !b.periodic }, el('option', { value: 'day', textContent: 'Every day' }), el('option', { value: 'week', textContent: 'Every week' }));
  every.value = b.every;
  const save = async () => {
    every.disabled = !periodic.checked;
    try { acctInfo = await api.account.setBackup({ onChange: onChange.checked, periodic: periodic.checked, every: every.value }); } catch (e) { toast(cleanErr(e), true); }
  };
  onChange.onchange = periodic.onchange = every.onchange = save;
  return el('div', { className: 'backupOpts' },
    el('h4', { textContent: 'Automatic backup' }),
    el('label', { className: 'row' }, onChange, ' On every change (about 4 seconds after)'),
    el('label', { className: 'row' }, periodic, ' Periodic', every),
    el('small', { className: 'muted', textContent: 'Periodic uploads waiting changes once the last backup is a day or a week old. With both off, use Backup now.' }));
}
// ---- See current backup: read-only view of the last upload (a local copy, kept after every successful backup) ----
let bkData = null;
const bkOpen = new Set(); // groups unfolded in the dialog
async function showBackup(btn) {
  btn.disabled = true;
  try { bkData = await api.account.lastBackup(); } catch (e) { toast(cleanErr(e), true); return; } finally { btn.disabled = false; }
  const f = bkData.files || {};
  $('#bkWhen').textContent = `Backed up ${new Date(bkData.updatedAt).toLocaleString()} · EranTerm ${bkData.version || '?'} · ${(f['servers.json'] || []).length} servers`
    + (bkData.source === 'drive' ? ' · downloaded from your Google Drive' : '') + '. Passwords and keys are never in the backup.';
  bkOpen.clear();
  $('#backupDlg .bkq').value = '';
  bkTab('tree');
  renderBkTree();
  renderBkSettings();
  $('#backupDlg').showModal();
}
function bkTab(t) {
  for (const b of $('#bkTabs').children) b.classList.toggle('on', b.dataset.tab === t);
  for (const p of $('#backupDlg').querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== t;
}
for (const b of $('#bkTabs').children) b.onclick = () => bkTab(b.dataset.tab);
$('#backupDlg .bkq').oninput = () => renderBkTree();
// Environment → group → server, like All Servers (no actions: it is the backup, not this computer's list).
function renderBkTree() {
  const f = bkData.files || {}, ed = { local: {}, envs: [], groups: {}, parents: {}, ...f['environments.json'] }, colors = f['group_colors.json'] || {};
  const userOf = Object.fromEntries((f['users.json'] || []).map(u => [u.id, u.username]));
  const envList = [{ id: 'local', name: ed.local.name || 'Local', color: ed.local.color }, ...ed.envs];
  const envOf = s => { const e = s.group ? ed.groups[s.group] : s.env; return envList.some(x => x.id === e) ? e : 'local'; };
  const q = $('#backupDlg .bkq').value.toLowerCase();
  const genv = g => (envList.some(x => x.id === ed.groups[g]) ? ed.groups[g] : 'local'), known = new Set([...(f['groups.json'] || []), ...(f['servers.json'] || []).map(s => s.group)]);
  const parents = cleanParents(ed.parents, (g, p) => known.has(g) && known.has(p) && genv(g) === genv(p));
  const list = (f['servers.json'] || []).filter(s => !q || [s.name, s.host, ...(s.group ? [...groupPath(s.group, parents), s.group] : [])].some(x => String(x).toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const rows = [];
  for (const e of envList) {
    const mine = list.filter(s => envOf(s) === e.id);
    const names = [...groupTree([...new Set([...(q ? [] : f['groups.json'] || []).filter(g => genv(g) === e.id), ...mine.map(s => s.group).filter(Boolean)])], parents), ...(mine.some(s => !s.group) ? [UNGROUPED] : [])];
    if (!names.length) continue;
    const etr = el('tr', { className: 'envtr' }, el('td', { colSpan: 2 }, chev(false), el('span', { className: 'ebar' }), el('b', { textContent: e.name }),
      el('small', { className: 'muted', textContent: `${names.length} group${names.length === 1 ? '' : 's'} · ${mine.length} server${mine.length === 1 ? '' : 's'}` })));
    etr.style.setProperty('--ec', e.color || 'var(--line)');
    rows.push(etr);
    const add = n => { // the group, its subgroups, its own servers
      const path = groupPath(n, parents), inside = groupsUnder(n, parents);
      const members = mine.filter(s => (s.group || UNGROUPED) === n), total = mine.filter(s => inside.includes(s.group || UNGROUPED)).length, shut = !q && !bkOpen.has(n);
      const gtr = el('tr', { className: 'grprow' + (shut ? ' shut' : '') + (path.length ? ' sub' : ''), onclick: () => { bkOpen[bkOpen.has(n) ? 'delete' : 'add'](n); renderBkTree(); } },
        el('td', { colSpan: 2 }, chev(shut), el('span', { className: 'fico' }, tiSvg('folder')), el('b', { textContent: n }),
          el('small', { className: 'muted gn', textContent: `${total} server${total === 1 ? '' : 's'}` })));
      gtr.style.setProperty('--d', path.length);
      if (colors[n]) { gtr.classList.add('gc'); gtr.style.setProperty('--gc', colors[n]); }
      rows.push(gtr);
      if (shut) return;
      subGroups(n, parents).filter(k => names.includes(k)).forEach(add);
      for (const s of members) {
        const login = s.userId ? userOf[s.userId] : s.username;
        rows.push(el('tr', { className: 'srow', style: `--d: ${path.length}`, title: `${login ? login + '@' : ''}${s.host}:${s.port}${s.details ? '\n' + s.details : ''}` },
          el('td', { className: 'sname' }, el('span', { className: 'sico' }, tiSvg('server')), el('b', { textContent: s.name }), el('small', { className: 'ip mono', textContent: s.host })),
          el('td', { className: 'r' }, el('span', { className: 'proto ' + (s.type === 'rdp' ? 'rdp' : 'ssh'), textContent: s.type === 'rdp' ? 'RDP' : 'SSH' }))));
      }
    };
    names.filter(n => !parents[n]).forEach(add);
  }
  $('#backupDlg tbody').replaceChildren(...(rows.length ? rows : [el('tr', {}, el('td', { className: 'muted', textContent: q ? 'No server matches.' : 'No servers in this backup.' }))]));
}
// Settings tab: what the backup holds, then every setting as a compact name/value list.
const BK_LABELS = { aiProvider: 'AI provider', autoUpdate: 'Automatic updates', updateEvery: 'Check for updates', updateNotify: 'Update notifications',
  'avail.on': 'Keep alive', 'avail.intervalSec': 'Keep-alive interval', 'avail.notifyApp': 'Notify in the app', 'avail.notifyOs': 'Notify in macOS', 'avail.awakeMin': 'Stay awake after lock (min)' };
function renderBkSettings() {
  const f = bkData.files || {}, n = v => (Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0);
  const counts = [['Servers', f['servers.json']], ['Groups', f['groups.json']], ['Environments', f['environments.json']?.envs], ['Saved users', f['users.json']],
    ['Scripts', f['scripts.json']], ['Script parameters', f['scriptvars.json']], ['Deployments', f['deployments.json']]];
  const flat = (o, pre = '') => Object.entries(o || {}).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flat(v, pre + k + '.') : [[pre + k, v]]));
  const label = k => BK_LABELS[k] || (/^ai\.(.+)\.model$/.exec(k) ? `AI model (${RegExp.$1})` : k.split('.').pop().replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()));
  const val = (k, v) => (typeof v === 'boolean' ? el('span', { className: 'pill ' + (v ? 'on' : 'off'), textContent: v ? 'On' : 'Off' })
    : el('span', { className: 'mono', textContent: k.endsWith('Sec') ? `${v} s` : Array.isArray(v) ? v.join(', ') || '—' : String(v) }));
  const st = flat(f['settings.json']);
  $('#backupDlg .bkset').replaceChildren(
    el('h4', { textContent: 'In this backup' }),
    el('div', { className: 'bkchips' }, ...counts.filter(([, v]) => v !== undefined).map(([t, v]) => el('span', { className: 'bkchip' }, el('b', { textContent: n(v) }), ' ' + t))),
    el('h4', { textContent: 'Settings' }),
    st.length ? el('dl', { className: 'bkkv' }, ...st.flatMap(([k, v]) => [el('dt', { textContent: label(k) }), el('dd', {}, val(k, v))]))
      : el('p', { className: 'muted', textContent: 'No settings in this backup.' }));
}
function renderTeam() {
  const a = acctInfo, t = a.team;
  const ROLE = { owner: 'Owner (manages the team)', admin: 'Admin (publishes and edits team items)', member: 'Member (uses team items)' };
  if (!a.signedIn) return $('#teamBox').replaceChildren(el('p', { className: 'muted', textContent: 'Sign in (Account tab) to use a shared team workspace.' }), teamHelp());
  if (!t) {
    return $('#teamBox').replaceChildren(
      el('p', { textContent: 'You are not on a team. Ask the team owner to add your email, then press Backup now in the Account tab.' }),
      el('p', { className: 'hint', textContent: 'Setting up the team for the first time? Create it: you become its owner and add your teammates by email.' }),
      el('button', { type: 'button', textContent: 'Create team', onclick: e => acctAction(e.currentTarget, () => api.team.create(), 'Team created: you are the owner') }),
      teamHelp());
  }
  const kids = [el('p', {}, 'Your role: ', el('b', { textContent: ROLE[a.role] || a.role }), el('span', { className: 'muted', textContent: ` · owner ${t.owner}` }))];
  if (a.role === 'owner') {
    const ta = (name, list) => { const x = el('textarea', { name, rows: 4, spellcheck: false, className: 'mono' }); x.value = list.join('\n'); return x; };
    const admins = ta('teamAdmins', t.admins), members = ta('teamMembers', t.members);
    const lab = (txt, help) => { const q = el('span', { className: 'qhelp', textContent: 'i' }); q.tabIndex = -1; q.dataset.tip = help; return el('span', { className: 'lt' }, txt, q); };
    kids.push(el('label', { className: 'stack' }, lab('Admins', 'Can publish and edit team servers, scripts and deployments. One email per line.'), admins),
      el('label', { className: 'stack' }, lab('Members', 'Can use team items. One email per line.'), members),
      el('button', { type: 'button', className: 'primary', textContent: 'Save team',
        onclick: e => acctAction(e.currentTarget, () => api.team.setMembers({ admins: admins.value, members: members.value }), 'Team saved') }),
      el('p', { className: 'hint', textContent: 'Each person signs in to EranTerm with that Google account. Removing an email removes their access to team items at their next sync.' }));
  } else {
    kids.push(el('p', { className: 'hint', textContent: `${t.admins.length} admin(s), ${t.members.length} member(s).` }));
  }
  if (teamAdmin()) {
    kids.push(el('p', { className: 'hint', textContent: 'Publish items with ⇪ on a server, script or deployment. Your global script variables:' }),
      el('button', { type: 'button', textContent: '⇪ Publish my global variables to the team',
        onclick: e => acctAction(e.currentTarget, () => api.team.publish('vars', 'globals'), 'Global variables published') }));
  }
  kids.push(teamHelp());
  $('#teamBox').replaceChildren(...kids);
}
const teamHelp = () => el('button', { type: 'button', className: 'sm', textContent: '? Help: Team / shared environments', onclick: () => api.help.manual('team-setup') });
// Something changed in the cloud (another computer, the team): reload what is on screen.
api.account.onChanged(async () => {
  await loadAcct();
  refreshServers();
  homeScriptsPanel?.load();
  deploys?.reload();
  if (homeMode === 'vcenter') vmPanel?.load(); // vCenters may have synced in
  if ($('#settingsDlg').open) renderAccount();
});

// ---- feedback (Help → Send Feedback…, side menu) ----
async function openFeedback() {
  await loadAcct();
  const f = $('#feedbackForm');
  f.reset();
  $('#feedbackWho').textContent = acctInfo.signedIn ? `Sent as ${acctInfo.email}, with your EranTerm version and OS.` : 'Sign in first (Settings → Account) so we know who sent it.';
  $('#feedbackDlg').returnValue = '';
  $('#feedbackDlg').showModal();
}
$('#feedbackForm').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'send') return;
  e.preventDefault(); // stay open on failure
  const btn = e.submitter;
  btn.disabled = true;
  try {
    await api.feedback.send($('#feedbackForm').elements.text.value);
    $('#feedbackDlg').close('send');
    toast('Thanks! Feedback sent.');
  } catch (err) { toast(cleanErr(err), true); } finally { btn.disabled = false; }
});
$('#feedbackBtn').onclick = openFeedback;
api.feedback.onOpen(openFeedback);

// Confirm / small form dialog. body: string or element(s). Resolves true on OK.
// With alt (a third button's label) it resolves 'ok', 'alt' or '' (cancel / Esc) instead.
function ask({ title, body, ok = 'OK', danger = false, okDisabled = false, alt = '', alt2 = '' }) {
  const dlg = $('#actDlg');
  dlg.querySelector('.actTitle').textContent = title;
  dlg.querySelector('.actBody').replaceChildren(...[].concat(body).map(b => (typeof b === 'string' ? el('p', { textContent: b }) : b)));
  const okBtn = dlg.querySelector('.actOk');
  okBtn.textContent = ok;
  okBtn.className = 'actOk ' + (danger ? 'danger-btn' : 'primary');
  okBtn.disabled = okDisabled;
  const altBtn = dlg.querySelector('.actAlt');
  altBtn.textContent = alt;
  altBtn.hidden = !alt;
  const alt2Btn = dlg.querySelector('.actAlt2');
  alt2Btn.textContent = alt2;
  alt2Btn.hidden = !alt2;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(res => dlg.addEventListener('close', () => {
    const r = dlg.returnValue;
    res(alt ? (['ok', 'alt', 'alt2'].includes(r) ? r : '') : r === 'ok');
  }, { once: true }));
}

// ---- AI helpers shared by Terminal and Logs ----
// Last n lines of an xterm's buffer as plain text (what's on screen plus scrollback).
function termText(term, n) {
  const b = term.buffer.active;
  const out = [];
  for (let i = Math.max(0, b.length - n); i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
  return out.join('\n').replace(/\n+$/, '');
}
function showAiAnswer(box, text) {
  box.replaceChildren(
    el('div', { className: 'aiOutHead' }, el('b', { textContent: '✦ AI analysis' }), el('span', { className: 'grow' }),
      iconBtn('⧉', 'Copy answer', () => navigator.clipboard.writeText(text).then(() => toast('Copied'))),
      iconBtn('×', 'Close', () => { box.hidden = true; })),
    el('div', { className: 'aiOutBody', textContent: text })); // plain text: model output is never rendered as HTML
  box.hidden = false;
}
// Missing / rejected key → message + button that opens AI configuration.
function showAiError(target, err) {
  const msg = cleanErr(err);
  if (msg.startsWith('NO_API_KEY')) {
    target.replaceChildren(msg.replace(/^NO_API_KEY:\s*/, '') + ' ',
      el('button', { type: 'button', className: 'sm primary', textContent: 'Add API key', onclick: () => openSettings(true) }));
  } else target.textContent = msg;
}
// Preview the theme while the dialog is open; Cancel/Esc restores the saved one.
$('#settingsForm').elements.theme.onchange = e => { document.documentElement.dataset.theme =
  e.target.value === 'system' ? (darkMq.matches ? 'dark' : 'light') : e.target.value; };
// Appearance tab: unticked colors show the theme default; any change previews live (Cancel/Esc restores).
const fontPx = (v, d) => Math.min(32, Math.max(8, Math.round(Number(v)) || d));
function fillAppear(f, a) {
  const tb = termBase(), cs = getComputedStyle(document.documentElement);
  for (const [k, def] of [['termBg', tb.background], ['termFg', tb.foreground],
    ['logBg', cs.getPropertyValue('--bg').trim()], ['logFg', cs.getPropertyValue('--fg').trim()]]) {
    f[k + 'On'].checked = !!a[k];
    f[k].value = a[k] || def;
  }
  f.termSize.value = a.termSize; f.logSize.value = a.logSize;
  f.logSame.checked = a.logSame;
  f.cursor.value = a.cursor || 'arrow';
  $('#settingsForm .aplog').disabled = a.logSame;
}
const readAppear = f => ({
  termBg: f.termBgOn.checked ? f.termBg.value : '', termFg: f.termFgOn.checked ? f.termFg.value : '',
  termSize: fontPx(f.termSize.value, APPEAR_DEF.termSize), logSame: f.logSame.checked,
  logBg: f.logBgOn.checked ? f.logBg.value : '', logFg: f.logFgOn.checked ? f.logFg.value : '',
  logSize: fontPx(f.logSize.value, APPEAR_DEF.logSize), cursor: f.cursor.value,
});
const previewAppear = () => { const f = $('#settingsForm').elements; appear = readAppear(f); $('#settingsForm .aplog').disabled = appear.logSame; applyTheme(); };
$('#settingsForm .appear').addEventListener('input', e => {
  if (e.target.type === 'color') e.target.form.elements[e.target.name + 'On'].checked = true; // picking a color turns it on
  previewAppear();
});
$('#appearReset').onclick = () => { fillAppear($('#settingsForm').elements, APPEAR_DEF); previewAppear(); };
// Messages inside the dialog (it no longer closes on a failed save).
const aiMsg = (text, kind = '') => { $('#aiMsg').textContent = text; $('#aiMsg').className = 'hint ' + kind; };
const aiNoKeyText = e => cleanErr(e).replace(/^NO_API_KEY:\s*/, '').replace(/\s*(Update it|Add one)? ?in Settings → AI configuration\./, ' Check the key and try again.');

// Save: validate + store first; close only when it worked.
$('#settingsForm').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'save') return; // Cancel closes as usual
  e.preventDefault();
  const f = $('#settingsForm').elements;
  const btn = e.submitter;
  btn.disabled = true;
  try {
    if (f.aiOn.checked) await api.settings.setAi({
      provider: f.aiProvider.value, model: f.aiModel.value,
      key: f.clearKey.checked ? null : f.apiKey.value.trim(),
    });
    if (+f.actMaxDays.value !== aiSettings.actMaxDays || +f.actMaxMB.value !== aiSettings.actMaxMB) {
      await api.settings.setActions({ actMaxDays: +f.actMaxDays.value, actMaxMB: +f.actMaxMB.value });
    }
    const upd = { on: f.autoUpdate.checked, every: f.updateEvery.value, popup: f.updPopup.checked, footer: f.updFooter.checked };
    if (upd.on !== aiSettings.autoUpdate || upd.every !== aiSettings.updateEvery || upd.popup !== aiSettings.updateNotify.popup || upd.footer !== aiSettings.updateNotify.footer) await api.settings.setUpdates(upd);
    if (f.logToFile.checked !== aiSettings.logToFile || f.logDir.value.trim() !== aiSettings.logDir || +f.logMaxMB.value !== aiSettings.logMaxMB || +f.logKeep.value !== aiSettings.logKeep) {
      await api.settings.setLog({ logToFile: f.logToFile.checked, logDir: f.logDir.value, logMaxMB: +f.logMaxMB.value, logKeep: +f.logKeep.value });
    }
    if (f.availOn.checked !== aiSettings.avail.on || Number(f.availSec.value) !== aiSettings.avail.intervalSec
      || f.availApp.checked !== aiSettings.avail.notifyApp || f.availOs.checked !== aiSettings.avail.notifyOs || f.availEnv.checked !== aiSettings.avail.followEnv || Number(f.availAwake.value) !== aiSettings.avail.awakeMin) {
      await api.settings.setAvail({ on: f.availOn.checked, intervalSec: f.availSec.value, notifyApp: f.availApp.checked, notifyOs: f.availOs.checked, followEnv: f.availEnv.checked, awakeMin: f.availAwake.value });
      availNotify = { notifyApp: f.availApp.checked, notifyOs: f.availOs.checked };
      aiSettings.avail = { ...aiSettings.avail, on: f.availOn.checked, intervalSec: Math.max(10, Number(f.availSec.value) || 60), notifyApp: f.availApp.checked, notifyOs: f.availOs.checked, followEnv: f.availEnv.checked, awakeMin: Math.min(1440, Math.max(0, Math.round(Number(f.availAwake.value)) || 0)) }; // the server form's "Disabled" label reads it
    }
    const vh = { on: f.vcHistOn.checked, ...histPolicy({ by: f.vcHistBy.value, count: f.vcHistCount.value, days: f.vcHistDays.value }) };
    if (JSON.stringify(vh) !== JSON.stringify(aiSettings.vcHist)) await api.settings.setVcHist(vh);
    if (vncPick !== aiSettings.vncViewer) await api.settings.setVncViewer(vncPick);
    if (f.rdpClient.value !== aiSettings.rdp.client) {
      const r = await api.settings.setRdpClient(f.rdpClient.value);
      if (r.installing) toast('Installing FreeRDP in the background. You will get a notification when it is ready.');
    }
    if (f.notify.checked && Notification.permission === 'default') Notification.requestPermission();
    try { localStorage.setItem('aiOn', f.aiOn.checked ? 'on' : 'off'); paintAi(); localStorage.setItem('theme', f.theme.value); localStorage.setItem('notify', f.notify.checked ? 'on' : 'off'); localStorage.setItem('defaultPanel', f.defaultPanel.value); localStorage.setItem('invView', f.invView.value); localStorage.setItem('invStart', f.invStart.value); localStorage.setItem('invRefresh', f.invRefresh.value); localStorage.setItem('restoreTabs', f.restoreTabs.checked ? 'on' : 'off'); localStorage.setItem('fmClick', f.fmClick.value); localStorage.setItem('termTimes', f.termTimes.value); setUploadPerms(f.upPerms.value); localStorage.setItem('localHist', JSON.stringify(histPolicy({ by: f.lhBy.value, count: f.lhCount.value, days: f.lhDays.value }))); localHist(); localStorage.setItem('navMode', f.navMode.value); localStorage.setItem('navBg', f.navBg.checked ? 'on' : 'off'); renderNav();
      localStorage.setItem('menuHidden', JSON.stringify(MENU_ITEMS.filter(id => !f['menu_' + id].checked)));
      localStorage.setItem('menuStart', f.menuStart.value); localStorage.setItem('menuAuto', f.menuAuto.checked ? 'on' : 'off'); localStorage.setItem('menuAutoSec', f.menuAutoSec.value);
      applyMenu(); if (MENU_ITEMS.some(id => !f['menu_' + id].checked && $('#' + id).classList.contains('active'))) setMode('all');
      localStorage.setItem('appearance', JSON.stringify(readAppear(f))); } catch { /* ignore */ }
    $('#settingsDlg').close('save');
    toast(`Settings saved. AI: ${f.aiOn.checked ? aiSettings.providers[f.aiProvider.value].label : 'off'}`);
  } catch (err) {
    aiMsg(aiNoKeyText(err), 'error');  } finally { btn.disabled = false; }
});
$('#settingsDlg').addEventListener('close', () => { appear = getAppear(); applyTheme(); });

$('#aiLoadModels').onclick = async () => {
  const f = $('#settingsForm').elements;
  const btn = $('#aiLoadModels');
  btn.disabled = true; aiMsg('Loading models…');
  try {
    const models = await api.ai.models({ provider: f.aiProvider.value, key: f.apiKey.value });
    $('#aiModelList').replaceChildren(...models.map(value => el('option', { value })));
    const cur = f.aiModel.value.trim().replace(/^models\//, '');
    aiMsg(`${models.length} models available. ` + (models.includes(cur) ? `"${cur}" is one of them ✓`
      : `"${cur}" is not in the list — click the Model field to pick one.`), models.includes(cur) ? 'ok' : 'warn');
  } catch (err) { aiMsg(aiNoKeyText(err), 'error'); }
  finally { btn.disabled = false; }
};
$('#aiTest').onclick = async () => {
  const f = $('#settingsForm').elements;
  const btn = $('#aiTest');
  btn.disabled = true; aiMsg('Testing…');
  try {
    const r = await api.ai.test({ provider: f.aiProvider.value, key: f.apiKey.value, model: f.aiModel.value });
    aiMsg(`Works ✓ ${r.model} answered "${r.reply}" in ${(r.ms / 1000).toFixed(1)} s. Click Save to keep it.`, 'ok');
  } catch (err) { aiMsg(aiNoKeyText(err), 'error'); }
  finally { btn.disabled = false; }
};

// ================= terminals =================
const shellsById = new Map(); // shellId -> terminal wrapper
api.ssh.onData((id, d) => {
  const t = shellsById.get(id);
  t?.term.write(d);
  if (t?.rec) t.rec.raw.push(typeof d === 'string' ? d : t.rec.dec.decode(d, { stream: true }));
});

// ================= terminal recorder =================
// A recording = the session's text at start (all scrollback) + every byte received after, saved as plain text
// to the logs & recordings folder. Sessions are the server page's terminal tabs: { t, title, tabEl, srv, v }.
const recs = new Set(); // sessions being recorded
function recStart(sess) {
  const b = sess.t.term.buffer.normal, end = b.baseY + b.cursorY, lines = [];
  for (let i = 0; i <= end; i++) {
    const l = b.getLine(i);
    const txt = l?.translateToString(i < end, 0, i < end ? undefined : b.cursorX) ?? '';
    if (l?.isWrapped && lines.length) lines[lines.length - 1] += txt; else lines.push(txt);
  }
  sess.t.rec = { t0: new Date(), head: lines.join('\n'), raw: [], dec: new TextDecoder() };
  recs.add(sess);
  recPaint();
}
const recStop = sess => { delete sess.t.rec; recs.delete(sess); recPaint(); };
// Saves each recording (one file per session) and stops it.
async function recSave(list) {
  const pad = n => String(n).padStart(2, '0');
  const saved = [];
  for (const sess of list) {
    const r = sess.t.rec;
    if (!r) continue;
    const d = r.t0, stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
    try {
      saved.push(await api.settings.saveRecording(`${sess.srv.name}_${stamp}_${sess.title}.txt`, r.head + plainText(r.raw.join('')) + '\n'));
      recStop(sess);
    } catch (e) { toast(`Recording of ${sess.srv.name} / ${sess.title} not saved: ${cleanErr(e)}`, true); }
  }
  if (saved.length) toast(saved.length === 1 ? `Recording saved: ${saved[0]}` : `${saved.length} recordings saved in ${saved[0].replace(/[\\/][^\\/]*$/, '')}`);
  return saved.length === list.length;
}
// Before stopping / closing recorded sessions: Save, Discard, or Cancel (false = keep them as they are).
async function recFinish(list, doing) {
  list = list.filter(x => recs.has(x));
  if (!list.length) return true;
  const names = list.map(x => `${x.srv.name} / ${x.title}`);
  const r = await ask({ title: `${doing}: recording in progress`, ok: list.length > 1 ? `Save ${list.length} recordings` : 'Save recording', alt: 'Discard',
    body: [`${list.length > 1 ? 'These sessions are' : 'This session is'} being recorded:`, el('p', { textContent: names.join('\n'), style: 'white-space:pre-line' }),
      'Save the recording to the logs & recordings folder (Settings → Logs & recordings)?'] });
  if (r === 'ok') return recSave(list);
  if (r === 'alt') list.forEach(recStop);
  return r === 'alt';
}
function recPaint() {
  $('#recAll').hidden = !recs.size;
  $('#recAll').replaceChildren('⏺', el('small', { textContent: 'Rec' }), ` ${recs.size}`);
  for (const v of views.values()) { v.tabEl.classList.toggle('rec', [...recs].some(x => x.v === v)); v.paintRec?.(); }
  paintTabGroups();
}
// Quit / close window during an update download or with recordings running: cancel it, ask, then quit for real.
let quitOk = false;
async function confirmQuit() {
  if (updState.phase === 'downloading' && !await ask({ title: 'Update is still downloading', ok: 'Quit anyway',
    body: `Version ${updState.version} is ${updState.percent}% downloaded. Quitting stops the download and nothing is installed.` })) return false;
  return recFinish([...recs], 'Quit EranTerm'); // true at once when nothing is recording
}
window.addEventListener('beforeunload', e => {
  if (quitOk || (!recs.size && updState.phase !== 'downloading')) return;
  e.preventDefault();
  e.returnValue = false; // Electron: cancels the close / quit without a dialog of its own
  if ($('#actDlg').open) return;
  confirmQuit().then(ok => { if (ok) { quitOk = true; api.quit(); } });
});
$('#recAll').onclick = async () => {
  const r = await ask({ title: `Stop all ${recs.size} recording${recs.size > 1 ? 's' : ''}?`, ok: 'Stop and save all', alt: 'Discard all',
    body: 'Save: each recorded terminal is saved as its own file in the logs & recordings folder. Discard: recordings are dropped, nothing is saved.' });
  if (r === 'ok') recSave([...recs]);
  if (r === 'alt') [...recs].forEach(recStop);
};
api.ssh.onClosed(id => {
  shellsById.get(id)?.term.writeln('\r\n\x1b[90m[session closed]\x1b[0m');
  for (const p of bcast.panes) if (p.t?.id === id && !p.failed) p.fail('session closed');
  shellsById.delete(id);
});

// ---- command suggestions: per-server history (this browser only) + common commands ----
const COMMON_CMDS = [
  'ls -la', 'ls -lah', 'cd ..', 'pwd', 'df -h', 'du -sh *', 'free -h', 'top', 'htop', 'uptime', 'whoami', 'uname -a',
  'ps aux', 'ps aux | grep ', 'kill -9 ', 'tail -f ', 'tail -n 100 ', 'less ', 'cat ', 'grep -rn ', 'find . -name ',
  'systemctl status ', 'systemctl restart ', 'journalctl -xe', 'journalctl -u ', 'sudo -i', 'sudo ',
  'docker ps', 'docker ps -a', 'docker logs -f ', 'docker exec -it ', 'docker compose up -d', 'docker compose logs -f',
  'ss -tulpn', 'netstat -an', 'ip addr', 'ping ', 'curl -I ', 'git status', 'git log --oneline -20', 'git pull',
  'chmod +x ', 'chown -R ', 'mkdir -p ', 'rm -rf ', 'cp -r ', 'mv ', 'tar czf ', 'tar xzf ', 'history | tail -50', 'clear', 'exit',
];
const histCache = new Map();
// localhost: entries carry a time and follow Settings → Terminal (localStorage localHist); other servers: see srvHist.
const localPolicy = () => { try { return histPolicy(JSON.parse(localStorage.getItem('localHist'))); } catch { return histPolicy(); } };
let localHistList = null;
function setLocalHist(list) {
  localHistList = pruneHist(list, localPolicy());
  try { localStorage.setItem('hist:' + LOCAL, JSON.stringify(localHistList)); } catch { /* no storage: session-only history */ }
  paintHistPanels();
}
function localHist(add) {
  if (!localHistList) { try { localHistList = JSON.parse(localStorage.getItem('hist:' + LOCAL)) || []; } catch { localHistList = []; } }
  if (add) setLocalHist([{ c: add, t: Date.now(), p: localHistList.find(x => x.c === add)?.p }, ...localHistList.filter(x => (x.c ?? x) !== add)]);
  else {
    const kept = pruneHist(localHistList, localPolicy());
    if (kept.length !== localHistList.length || typeof localHistList[0] === 'string') setLocalHist(kept);
  }
  return localHistList;
}
function clearLocalHist() { localHistList = []; try { localStorage.removeItem('hist:' + LOCAL); } catch { /* ignore */ } paintHistPanels(); }
localHist(); // expired commands go at startup, not only when a terminal is used
// History panel at the left of the localhost Terminal, filled by every localhost terminal. Double-click (or Enter) copies a
// command and puts it at the prompt (not run). Open or closed (History in the side menu) is shared by all localhost tabs
// and remembered (localStorage lhPanel).
function paintHistPanels() {
  const open = !document.body.classList.contains('noLhPanel');
  for (const b of $$('.lhnav')) { b.classList.toggle('active', open); b.ariaPressed = String(open); }
  for (const p of $$('.lhpanel')) p.paint();
}
const toggleHistPanel = () => {
  const open = !document.body.classList.toggle('noLhPanel');
  try { localStorage.setItem('lhPanel', open ? 'on' : 'off'); } catch { /* not remembered */ }
  paintHistPanels();
};
try { document.body.classList.toggle('noLhPanel', localStorage.getItem('lhPanel') === 'off'); } catch { /* shown */ }
// A History panel's list: list() newest first, set(list) saves and repaints; import() (servers only) pulls the
// server's own shell history.
const histWinPanels = new Map(); // key -> the panel whose undocked window is open
api.chist.onOp((key, op, a) => histWinPanels.get(key)?.op(op, a));
api.chist.onClosed(key => histWinPanels.get(key)?.setUndocked(false)); // window closed with its close button: dock back
api.chist.onBounds((key, b) => histWinPanels.get(key)?.saveBounds(b));
const localStore = { key: LOCAL, title: 'History · localhost', list: () => localHistList || localHist(), set: l => setLocalHist(l), fkey: 'lhwin',
  empty: 'Commands you run in localhost terminals are listed here.' };
async function editHistCmd(x, store) {
  const inp = el('input', { value: x.c, spellcheck: false });
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#actDlg').close('ok'); } }; // else Enter presses Cancel, the first button
  if (!await ask({ title: 'Edit command', ok: 'Save', body: inp })) return;
  const c = inp.value.trim();
  if (c) store.set(store.list().filter(y => y === x || y.c !== c).map(y => (y === x ? { ...y, c } : y)));
}
async function clearHistList(store) {
  if (!await ask({ title: 'Clear the history list?', ok: 'Clear', danger: true, body: 'Every command that is not pinned is deleted. This cannot be undone.' })) return;
  store.set(store.list().filter(x => x.p));
}
function makeHistPanel(curSess, store = localStore) {
  const inp = el('input', { type: 'search', placeholder: 'Search commands…', spellcheck: false });
  const box = el('div', { className: 'lhlist' }), note = el('small', { className: 'muted' });
  const clear = el('button', { type: 'button', className: 'icon danger lhclear', title: 'Clear list: delete every command that is not pinned', onclick: () => clearHistList(store) }, tiSvg('trash'));
  const undock = el('button', { type: 'button', className: 'icon lhundock', title: 'Undock: open in its own window', 'aria-label': 'Undock', onclick: () => setUndocked(true) });
  undock.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="12" height="11" rx="2"/><path d="M9 5h10a2 2 0 0 1 2 2v9"/></svg>'; // static markup, same icon as the log History page's "Undocked"
  const imp = store.import ? iconBtn('⟳', 'Import From Server', () => panel.importNow(), 'icon lhimport') : null;
  const head = el('header', {}, el('b', { textContent: 'History' }), el('span', { className: 'grow' }), imp, undock, clear,
    iconBtn('×', 'Close the history panel', () => panel.close(), 'icon lhclose'));
  const panel = el('aside', { className: 'lhpanel' }, head, inp, note, box);
  // Undocked: the list moves to its own OS window (cmdhist.html, any monitor, resizable); this panel hides and keeps the
  // list, sends it there (sendState) and applies what the user does there (panel.op). Open/closed and bounds: localStorage store.fkey.
  const undocked = () => panel.classList.contains('undocked');
  const fget = () => { try { return JSON.parse(localStorage.getItem(store.fkey)) || {}; } catch { return {}; } };
  const fset = o => { try { localStorage.setItem(store.fkey, JSON.stringify({ ...fget(), ...o })); } catch { /* not remembered */ } };
  function setUndocked(on, save = true) {
    panel.classList.toggle('undocked', on);
    if (on) {
      histWinPanels.set(store.key, panel);
      const b = fget();
      api.chist.open(store.key, store.title, b.w ? b : null);
    } else if (histWinPanels.get(store.key) === panel) {
      histWinPanels.delete(store.key);
      api.chist.close(store.key);
    }
    if (save) fset({ on });
  }
  panel.setUndocked = setUndocked;
  panel.isUndocked = undocked;
  panel.saveBounds = b => fset(b);
  const sendState = () => { if (undocked()) api.chist.state(store.key, { title: store.title, list: store.list(), empty: store.empty, canImport: !!store.import, busy }); };
  panel.op = (op, a) => {
    const list = () => store.list();
    if (op === 'ready') sendState();
    else if (op === 'use') use(a, false); // the window copied it
    else if (op === 'pin') store.set(list().map(y => (y.c === a ? { ...y, p: !y.p } : y)));
    else if (op === 'del') store.set(list().filter(y => y.c !== a));
    else if (op === 'edit') { const c = String(a?.to || '').trim(); if (c) store.set(list().filter(y => y.c === a.from || y.c !== c).map(y => (y.c === a.from ? { ...y, c } : y))); }
    else if (op === 'clear') store.set(list().filter(x => x.p)); // the window asked first
    else if (op === 'import') panel.importNow();
    else if (op === 'dock') setUndocked(false);
  };
  const use = (c, copy = true) => {
    if (copy) navigator.clipboard.writeText(c).catch(() => toast('Could not copy to the clipboard'));
    const sess = curSess();
    if (sess?.t.id) sess.t.term.input(c); // through onData, as if typed
    sess?.t.term.focus();
  };
  const row = x => el('div', { className: 'lhrow' + (x.p ? ' pinned' : '') },
    el('button', { type: 'button', className: 'lhcmd', title: `${x.c}\n${x.t ? new Date(x.t).toLocaleString() + '\n' : ''}Double-click: copy and paste to the terminal`,
      ondblclick: () => use(x.c), onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); use(x.c); } } }, el('code', { textContent: x.c })),
    iconBtn('📌', x.p ? 'Unpin' : 'Pin to the top', () => store.set(store.list().map(y => (y === x ? { ...y, p: !y.p } : y))), 'icon lhpin'),
    iconBtn('✎', 'Edit', () => editHistCmd(x, store)),
    iconBtn('×', 'Delete', () => store.set(store.list().filter(y => y !== x))));
  let busy = false;
  panel.paint = () => {
    sendState();
    const list = store.list(), f = inp.value.toLowerCase(), hit = list.filter(x => x.c.toLowerCase().includes(f));
    const top = [...hit.filter(x => x.p), ...hit.filter(x => !x.p)].slice(0, 500);
    box.replaceChildren(...top.map(row));
    clear.disabled = list.every(x => x.p);
    note.textContent = busy ? 'Importing the shell history from the server…' : !list.length ? store.empty
      : !hit.length ? 'No matches' : hit.length > top.length ? `${top.length} of ${hit.length.toLocaleString()} shown` : '';
  };
  panel.importNow = async () => {
    if (busy) return;
    busy = true; if (imp) imp.disabled = true; panel.paint();
    try {
      const n = await store.import();
      toast(n ? `Imported ${n.toLocaleString()} command${n === 1 ? '' : 's'} from the server's shell history` : "No new commands in the server's shell history");
    } catch (e) { toast(`History import: ${cleanErr(e)}`, true); }
    busy = false; if (imp) imp.disabled = false; panel.paint();
  };
  inp.oninput = panel.paint;
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const first = box.querySelector('code'); if (first) use(first.textContent); } };
  if (fget().on) setUndocked(true, false); // it was undocked when the app last closed
  return panel;
}
// Other servers: [{ c, t?, p? }] newest first in localStorage hist:<id> (older versions kept plain strings), at most
// SRV_HIST_MAX unpinned. Commands run here are added as you type them; Import adds the server's own shell history.
const SRV_HIST_MAX = 1000;
function srvHist(serverId) {
  if (!histCache.has(serverId)) {
    let h = [];
    try { h = JSON.parse(localStorage.getItem('hist:' + serverId)) || []; } catch { /* no storage: session-only history */ }
    histCache.set(serverId, h.map(x => (typeof x === 'string' ? { c: x } : x)));
  }
  return histCache.get(serverId);
}
function setSrvHist(serverId, list) {
  let n = 0;
  const h = list.filter(x => x.p || n++ < SRV_HIST_MAX);
  histCache.set(serverId, h);
  try { localStorage.setItem('hist:' + serverId, JSON.stringify(h)); } catch { /* ignore */ }
  for (const p of $$('.lhpanel.srv')) if (p.dataset.sid === serverId) p.paint();
}
// Imported commands go after the ones already listed (those were run here, so they are newer); returns how many were new.
async function importSrvHist(serverId, connId) {
  if (!connId) throw new Error('not connected to the server yet');
  const got = await api.ssh.shellHist(connId), cur = srvHist(serverId), have = new Set(cur.map(x => x.c));
  const add = got.filter(x => !have.has(x.c));
  const info = new Map(got.map(x => [x.c, x]));
  const known = cur.map(x => { const g = info.get(x.c); return g ? { ...g, ...x, sh: g.sh, ln: g.ln } : x; });
  setSrvHist(serverId, [...known, ...add]);
  return add.length;
}
const srvStore = (serverId, conn, name) => ({ key: serverId, title: `History · ${name}`, list: () => srvHist(serverId), set: l => setSrvHist(serverId, l), fkey: 'shwin',
  import: () => importSrvHist(serverId, conn()),
  empty: "Commands you run on this server, and the server's own shell history (⟳ imports it), are listed here." });
function getHist(serverId) {
  if (serverId === LOCAL) return localHist().map(x => x.c);
  return srvHist(serverId).map(x => x.c);
}
function pushHist(serverId, cmd) {
  if (serverId === LOCAL) return localHist(cmd);
  const old = srvHist(serverId);
  const was = old.find(x => x.c === cmd);
  setSrvHist(serverId, [{ c: cmd, t: Date.now(), p: was?.p, sh: was?.sh, ln: was?.ln }, ...old.filter(x => x.c !== cmd)]);
}

// Master AI switch (Settings → AI, localStorage aiOn): off hides every AI control (CSS body.noAi).
const aiOn = () => { try { return localStorage.getItem('aiOn') !== 'off'; } catch { return true; } };
const paintAi = () => document.body.classList.toggle('noAi', !aiOn());
paintAi();
$('#settingsForm').elements.aiOn.onchange = e => { $('#aiOpts').hidden = !e.target.checked; };
// Terminal Ask AI bar: hidden/shown for all servers at once, remembered (localStorage termAi).
const setTermAi = on => { document.body.classList.toggle('noTermAi', !on); try { localStorage.setItem('termAi', on ? 'on' : 'off'); } catch { /* not remembered */ } };
try { document.body.classList.toggle('noTermAi', localStorage.getItem('termAi') === 'off'); } catch { /* shown */ }
onDocs('click', e => { if (e.target.closest('.tAiHide')) setTermAi(false); else if (e.target.closest('.tAiShow')) setTermAi(true); });
// Log sources list: folded/shown for all servers at once, remembered (localStorage logSrc).
const setLogSrc = on => { document.body.classList.toggle('noLogSrc', !on); try { localStorage.setItem('logSrc', on ? 'on' : 'off'); } catch { /* not remembered */ } };
try { document.body.classList.toggle('noLogSrc', localStorage.getItem('logSrc') === 'off'); } catch { /* shown */ }
onDocs('click', e => { if (e.target.closest('.lsrcHide')) setLogSrc(false); else if (e.target.closest('.lsrcShow')) setLogSrc(true); });
const pasteAsScript = term => navigator.clipboard.readText().then(t => t && term.paste('```\n' + t.replace(/\n+$/, '') + '\n```')); // paste() goes through onData: Broadcast gets it too

// Remembers when each line arrived and shows it at the right: never (the default), while the pointer is on the scrollbar, or always (Settings → General).
function lineTimes(term, host) {
  const lt = new LineTimes(), buf = term.buffer.normal; // full-screen programs (the alternate screen) have no scrollback
  const col = el('div', { className: 'ltimes', hidden: true });
  host.append(col);
  const wrapped = y => !!buf.getLine(y)?.isWrapped;
  const cursor = () => buf.baseY + buf.cursorY;
  // xterm doesn't tell how many lines left a full scrollback; a marker moves up with them. It sits just above the screen,
  // because clearing the screen removes the markers on it.
  let pin = null, pinRow = 0, pinBase = 0;
  const repin = () => { pin?.dispose(); pinBase = buf.baseY; pinRow = Math.max(0, buf.baseY - 1); pin = term.registerMarker(pinRow - cursor()); };
  const sync = () => {
    if (!pin) return;
    if (pin.line >= 0) { if (pin.line < pinRow) lt.drop(pinRow - pin.line); } else if (pinBase) lt.drop(pinBase); // the whole scrollback was cleared
  };
  term.onWriteParsed(() => {
    if (term.buffer.active.type !== 'normal') return;
    sync(); lt.add(cursor(), Date.now(), !buf.getLine(cursor())?.translateToString(true)); repin();
  });
  let over = false;
  const paint = () => {
    const mode = termTimes(), on = (mode === 'always' || (mode === 'hover' && over)) && term.buffer.active.type === 'normal' && term.options.fontSize !== MINI_FONT;
    col.hidden = !on;
    if (!on) return;
    const hr = host.getBoundingClientRect(), sr = term.element.querySelector('.xterm-screen').getBoundingClientRect(), ch = sr.height / term.rows, end = cursor(), now = Date.now();
    col.style.cssText = `top:${sr.top - hr.top}px;font-size:${term.options.fontSize - 1}px;line-height:${ch}px`;
    col.replaceChildren(...Array.from({ length: term.rows }, (_, i) => {
      const y = buf.viewportY + i, t = y <= end ? lt.at(y) : null;
      return el('div', { textContent: t ? lineTimeText(t, now) : '', style: `height:${ch}px` });
    }));
  };
  const hover = on => { if (on !== over) { over = on; paint(); } };
  host.addEventListener('pointermove', e => { if (!e.buttons) hover(e.clientX >= host.getBoundingClientRect().right - 20); }); // a drag that began on the scrollbar keeps them
  host.addEventListener('pointerleave', () => hover(false));
  term.onRender(() => { if (!col.hidden || termTimes() === 'always') paint(); }); // new output, scrolling, resizing
  return {
    rewrap(resize) {
      sync();
      const packed = lt.pack(wrapped, cursor());
      resize();
      lt.unpack(packed, wrapped, cursor());
      if (term.buffer.active.type === 'normal') repin();
      else { pinRow = Math.max(0, pin?.line ?? 0); pinBase = pin?.line >= 0 ? buf.baseY : 0; } // markers can't be set now; this one was moved along
    },
  };
}
// opts.input(data): where typed keys go (Broadcast sends them to many shells); default: this shell.
function makeTerm(host, connId, cwd, serverId, opts = {}) {
  const term = new Terminal({
    cursorBlink: true, fontSize: appear.termSize, fontFamily: 'Menlo, monospace',
    theme: termTheme(),
    scrollback: 100000, // ponytail: keep the whole session while connected (reconnect builds a fresh terminal); ~100 MB worst case per tab, lower it if memory bites
  });
  allTerms.set(term, () => refit());
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);
  const t = { term, id: null };
  const send = d => (opts.input ? opts.input(d) : api.ssh.write(t.id, d));
  const refit = () => {
    if (!host.offsetParent) return;
    const cols = fit.proposeDimensions()?.cols;
    if (cols && cols !== term.cols) times.rewrap(() => fit.fit()); else fit.fit();
  };
  const times = lineTimes(term, host);
  const ro = new ResizeObserver(refit); // handles window resize and hidden->shown
  ro.observe(host);
  refit();

  // We only know what the user typed since the last Enter; anything that moves the cursor
  // (arrows, shell Tab-completion, Ctrl-keys) makes that unknowable, so tracking stops until Enter.
  // Suggestions show only when the screen line really ends with what we tracked: that also hides
  // them at password prompts (no echo), and keeps unechoed input out of history.
  const sug = { line: '', lost: false, echoed: false, items: [], idx: 0, box: el('div', { className: 'suggest', hidden: true }) };
  host.append(sug.box);
  const cursorLine = () => {
    const b = term.buffer.active;
    return b.getLine(b.baseY + b.cursorY)?.translateToString(true) || '';
  };
  const hide = () => { sug.box.hidden = true; sug.items = []; };
  function refresh() {
    const typed = sug.line;
    if (sug.lost || typed.trim().length < 1 || term.buffer.active.type === 'alternate') return hide();
    if (!cursorLine().trimEnd().endsWith(typed.trimEnd())) return hide();
    sug.echoed = true; // the shell echoes this line, so it's not a password prompt
    const seen = new Set();
    sug.items = [...getHist(serverId), ...COMMON_CMDS]
      .filter(c => c.startsWith(typed) && c !== typed && !seen.has(c) && seen.add(c))
      .slice(0, 6);
    if (!sug.items.length) return hide();
    sug.idx = 0;
    render();
  }
  function render() {
    sug.box.replaceChildren(
      ...sug.items.map((c, i) => el('div', {
        className: 'sitem' + (i === sug.idx ? ' active' : ''),
        onmousedown: e => { e.preventDefault(); sug.idx = i; accept(); },
      }, el('b', { textContent: sug.line }), el('span', { textContent: c.slice(sug.line.length) }))),
      el('div', { className: 'shint', textContent: 'Tab accept · ↑↓ choose · Esc close' }));
    sug.box.hidden = false;
    // place under (or above, near the bottom) the start of the typed text
    const screen = term.element.querySelector('.xterm-screen');
    const hr = host.getBoundingClientRect(), sr = screen.getBoundingClientRect();
    const cw = sr.width / term.cols, ch = sr.height / term.rows;
    const b = term.buffer.active;
    sug.box.style.left = `${sr.left - hr.left + Math.max(0, b.cursorX - sug.line.length) * cw}px`;
    const y = sr.top - hr.top + b.cursorY * ch;
    if (b.cursorY > term.rows / 2) { sug.box.style.top = ''; sug.box.style.bottom = `${hr.height - y + 2}px`; }
    else { sug.box.style.bottom = ''; sug.box.style.top = `${y + ch + 2}px`; }
  }
  function accept() {
    const rest = sug.items[sug.idx]?.slice(sug.line.length);
    if (rest && t.id) { send(rest); sug.line += rest; }
    hide();
  }
  // localhost history also wants commands finished with Tab, ↑ or cursor keys, which typed text alone can't tell: remember where
  // the prompt ended (the cursor at the first key) and read the command from the screen at Enter. Unechoed input is never on screen.
  let start = null; // { m: marker, x, bad }
  function trackStart(d) {
    if (d === '\r') { start?.m?.dispose(); start = null; return; }
    if (d === '\x03' || (d === '\x0c' && !sug.line && !sug.lost)) { start?.m?.dispose(); start = null; return; } // Ctrl-C / Ctrl-L: a new prompt
    if (!start && term.buffer.active.type === 'normal') start = { m: term.registerMarker(0), x: term.buffer.active.cursorX, bad: false };
    if (start && (d === '\x0c' || /[\r\n]/.test(d))) start.bad = true; // the prompt moved, or several lines were pasted
  }
  function screenLine() {
    const b = term.buffer.active;
    if (!start?.m || start.bad || !start.x || start.m.line < 0 || b.type !== 'normal') return '';
    let out = '';
    for (let y = start.m.line; y === start.m.line || b.getLine(y)?.isWrapped; y++) {
      const line = b.getLine(y);
      if (/i-search\)/.test(line.translateToString())) return ''; // bash Ctrl-R replaces the prompt
      for (let x = y === start.m.line ? start.x : 0; x < term.cols; x++) {
        const c = line.getCell(x);
        if (c.getChars() && (c.isDim() || (c.isFgPalette() && c.getFgColor() === 8))) return out.trim(); // gray autosuggestion after the command
        if (c.getWidth()) out += c.getChars() || ' ';
      }
    }
    return out.replace(/\s{10,}\S.*$/, '').trim(); // a right-hand prompt
  }
  function track(d) {
    if (serverId === LOCAL) {
      if (d === '\r' && sug.lost) { const c = screenLine(); if (c) pushHist(serverId, c); }
      trackStart(d);
    }
    if (d === '\r') {
      const cmd = sug.line.trim();
      if (!scr.on) scr.armed = sug.lost ? screenCmd(cursorLine(), true) : screenCmd(cmd); // a screen that never starts is disarmed by the next Enter
      if (cmd && !sug.lost) {
        if (sug.echoed) pushHist(serverId, cmd);
        else { // Enter beat the echo (paste + Enter, slow link): look at that screen row once it's drawn
          const b = term.buffer.active, row = b.baseY + b.cursorY;
          setTimeout(() => { if (b.getLine(row)?.translateToString(true).includes(cmd)) pushHist(serverId, cmd); }, 500);
        }
      }
      sug.line = ''; sug.lost = false; sug.echoed = false;
      return hide();
    }
    if (d === '\x7f' || d === '\b') sug.line = sug.line.slice(0, -1);
    else if (d === '\x03' || d === '\x15') { sug.line = ''; sug.lost = false; sug.echoed = false; } // Ctrl-C / Ctrl-U clear the line
    else if (/^[^\x00-\x1f\x7f]+$/.test(d)) sug.line += d;                    // typed or pasted text
    else { sug.lost = true; return hide(); }                                  // arrows, Tab, other control keys
    setTimeout(refresh); // in case the echo was already drawn before we updated the line
  }
  // Option (Alt) word editing, as in macOS text fields. xterm.js 6 sends Option+←/→ as ESC[1;3D/C, which shells don't bind
  // (and ESC b/f fails in vi mode, e.g. zsh with EDITOR=vim), and Option+Backspace as ESC DEL, which plain sh ignores.
  // So Option+Backspace sends Ctrl-W (every shell and the tty itself), and Option+←/→ count the columns to the word
  // boundary on the screen and send that many plain ←/→, which work wherever arrows do.
  function wordKeys(key) {
    if (key === 'Backspace') return '\x17';
    const b = term.buffer.active, dir = key === 'ArrowLeft' ? -1 : 1;
    let top = b.baseY + b.cursorY, bottom = top;
    while (top > 0 && b.getLine(top)?.isWrapped) top--;               // a long command wraps over several rows
    while (b.getLine(bottom + 1)?.isWrapped) bottom++;
    const cells = [];
    for (let y = top; y <= bottom; y++) {
      const line = b.getLine(y);
      for (let x = 0; x < term.cols; x++) { const c = line?.getCell(x); cells.push(!c ? ' ' : c.getWidth() === 0 ? '' : c.getChars() || ' '); }
    }
    const n = wordSteps(cells, (b.baseY + b.cursorY - top) * term.cols + b.cursorX, dir);
    const arrow = '\x1b' + (term.modes.applicationCursorKeysMode ? 'O' : '[') + (dir < 0 ? 'D' : 'C');
    return arrow.repeat(n);
  }
  term.attachCustomKeyEventHandler(e => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ['Backspace', 'ArrowLeft', 'ArrowRight'].includes(e.key)
        && (e.key === 'Backspace' || term.buffer.active.type === 'normal')) { // full-screen apps (vim, less) keep xterm's own keys
      if (e.type === 'keydown') { e.preventDefault(); const d = wordKeys(e.key); if (d) term.input(d); } // via onData: tracking and Broadcast see it
      return false;
    }
    if (sug.box.hidden || e.type !== 'keydown') return true;
    if (e.key === 'Tab') { e.preventDefault(); accept(); return false; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      sug.idx = (sug.idx + (e.key === 'ArrowDown' ? 1 : -1) + sug.items.length) % sug.items.length;
      render();
      return false;
    }
    if (e.key === 'Escape') { hide(); return false; }
    return true;
  });
  // With no scrollback (alternate screen) xterm turns the wheel into ↑/↓ keys. Under tmux/screen those reach the pane's
  // busy program, which echoes ^[[A^[[B (tmux/screen always set app-cursor mode, so that can't tell them from vim).
  // So the wheel only scrolls our own scrollback or goes to apps that asked for mouse reporting (tmux "mouse on", vim mouse=a).
  // GNU screen keeps its scrollback to itself on the alternate screen, so neither the wheel nor the scrollbar can reach it.
  // Started from this terminal, we ignore its switch to the alternate screen (what "termcapinfo xterm* ti@:te@" in
  // ~/.screenrc does): screen then draws on the normal screen, and lines it scrolls off land in our scrollback.
  const scr = { armed: false, on: false, left: false, unused: false }; // armed: Enter ran a screen command; on: screen is drawing (until it exits/detaches, then left); unused: nothing typed since it was left
  const altOnly = ps => ps.length > 0 && ps.every(p => p === 47 || p === 1047 || p === 1049);
  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, ps => {
    if (!scr.armed || !altOnly(ps)) return false;
    scr.armed = false; scr.on = true; scr.left = false;
    return true; // swallowed: stay on the normal screen
  });
  term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, ps => {
    if (!scr.on || !altOnly(ps)) return false;
    scr.on = false; scr.left = scr.unused = true;
    return true;
  });
  term.attachCustomWheelEventHandler(() => term.modes.mouseTrackingMode !== 'none' || term.buffer.active.type === 'normal');
  term.onWriteParsed(() => { if (sug.line) refresh(); }); // re-check after the shell echoes
  term.onScroll(hide);

  t.ready = api.ssh.shell(connId, term.cols, term.rows, cwd).then(id => {
    t.id = id;
    shellsById.set(id, t);
    term.onData(d => { scr.unused = false; track(d); send(d); }); // track first: Enter must see the line before the echo
    term.onResize(({ cols, rows }) => api.ssh.resize(id, cols, rows));
    api.ssh.resize(id, term.cols, term.rows); // size may have changed while the shell was opening
  }, e => term.writeln(`\x1b[31m${cleanErr(e)}\x1b[0m`));
  t.run = async cmd => {
    await t.ready;
    if (!t.id) return;
    if (!scr.on && cmd.endsWith('\r') && screenCmd(cmd.slice(0, -1))) { scr.armed = true; scr.left = false; } // not typed, so track() doesn't see it
    api.ssh.write(t.id, cmd);
  };
  t.backFromScreen = () => scr.left && scr.unused; // still at the prompt it returned to
  t.leftScreen = () => scr.left; // detached from the screen it was in, or that screen ended
  // ---- search: highlight every hit and put a red line on its row in the scrollbar ----
  let hits = [], needleLen = 0, at = -1;
  const rule = el('div', { className: 'srule' }); // red ticks over the scrollbar, one per hit row
  const layer = el('div', { className: 'shl' });  // yellow boxes over the visible hits (own overlay: no xterm decoration API)
  host.append(rule, layer);
  function paint() {
    layer.replaceChildren();
    const screen = term.element?.querySelector('.xterm-screen');
    if (!hits.length || !screen) return;
    const hr = host.getBoundingClientRect(), sr = screen.getBoundingClientRect();
    if (!sr.width || !term.cols) return;
    const cw = sr.width / term.cols, ch = sr.height / term.rows, vy = term.buffer.active.viewportY;
    hits.forEach((h, i) => {
      if (h.y < vy || h.y >= vy + term.rows) return;
      layer.append(el('i', { className: i === at ? 'cur' : '', style:
        `left:${sr.left - hr.left + h.x * cw}px;top:${sr.top - hr.top + (h.y - vy) * ch}px;width:${needleLen * cw}px;height:${ch}px` }));
    });
  }
  term.onScroll(paint); term.onResize(paint);
  term.onWriteParsed(() => { if (hits.length) requestAnimationFrame(paint); });
  t.clearSearch = () => { hits = []; at = -1; rule.replaceChildren(); layer.replaceChildren(); };
  t.hitCount = () => hits.length;
  t.search = str => { // case-insensitive substring; returns the number of hits (capped)
    t.clearSearch();
    const needle = str.toLowerCase();
    if (!needle) return 0;
    needleLen = needle.length;
    const b = term.buffer.active, ticks = new Set();
    for (let y = 0; y < b.length && hits.length < 2000; y++) {
      const text = b.getLine(y)?.translateToString(true).toLowerCase() ?? '';
      for (let x = text.indexOf(needle); x >= 0 && hits.length < 2000; x = text.indexOf(needle, x + needleLen)) { hits.push({ y, x }); ticks.add(y); }
    }
    rule.replaceChildren(...[...ticks].map(y => el('i', { style: `top:${(y / b.length) * 100}%` })));
    paint();
    return hits.length;
  };
  // step to the next (dir 1) or previous (-1) hit, wrapping; returns its 1-based number (0 = none)
  t.jump = dir => {
    if (!hits.length) return 0;
    at = (at + dir + hits.length) % hits.length;
    term.scrollToLine(Math.max(0, hits[at].y - 3));
    paint();
    return at + 1;
  };
  host.addEventListener('contextmenu', async e => {
    e.preventDefault();
    const sel = term.getSelection();
    const pick = await api.menu(menuOrder([
      { id: 'copy', label: 'Copy', enabled: !!sel },
      { id: 'paste', label: 'Paste' },
      { id: 'script', label: 'Paste as a script' },
    ]));
    if (pick === 'copy') navigator.clipboard.writeText(sel);
    else if (pick === 'paste') navigator.clipboard.readText().then(x => x && term.paste(x));
    else if (pick === 'script') pasteAsScript(term);
    term.focus();
  });
  t.refit = refit;
  t.dispose = () => {
    ro.disconnect();
    if (t.id) { api.ssh.closeShell(t.id); shellsById.delete(t.id); }
    term.dispose();
    host.replaceChildren();
  };
  return t;
}

// ================= scripts panel (server Terminal, home Scripts module, Broadcast) =================
// box: a clone of #scriptsTpl. run(keys): types a script into a terminal; without it there is no Run button.
let globalVars = {}; // shared by all scripts; a script's own (local) variable of the same name wins
function makeScriptsPanel(box, { run, targets = () => [] } = {}) { // targets(): the servers it runs on
  const q = sel => box.querySelector(sel);
  let scripts = [], dragId = null;
  const activeTags = new Set();
  const pref = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not remembered */ } };
  let sortMode = pref('scriptSort', 'manual');
  q('.sc-sort').value = sortMode;
  q('.sc-tagmode').value = pref('scriptTagMode', 'or');
  q('.sc-builtin').checked = pref('scriptShowBuiltin', '') === '1'; // off by default
  q('.sc-builtin').onchange = () => { setPref('scriptShowBuiltin', q('.sc-builtin').checked ? '1' : ''); render(); };
  q('.sc-osonly').checked = pref('scriptOsOnly', '1') === '1'; // on by default
  q('.sc-osonly').onchange = () => { setPref('scriptOsOnly', q('.sc-osonly').checked ? '1' : '0'); render(); };
  q('.sc-tagmode').onchange = () => { setPref('scriptTagMode', q('.sc-tagmode').value); render(); };
  // built-ins carry the 'built-in' tag; removing that tag makes one count as the user's
  let osTags = null; // tags matching the targets' OS; null = unknown
  const shown = () => {
    const only = q('.sc-osonly').checked && osTags;
    return scripts.filter(x => (q('.sc-builtin').checked || !(x.tags || []).includes('built-in'))
      && (!only || (x.tags || []).some(t => osTags.has(t))));
  };
  const lastRun = () => { try { return JSON.parse(localStorage.getItem('scriptLastRun')) || {}; } catch { return {}; } };
  const tagMatch = x => !activeTags.size || [...activeTags][q('.sc-tagmode').value === 'and' ? 'every' : 'some'](t => (x.tags || []).includes(t));

  async function load() {
    try { [scripts, globalVars] = await Promise.all([api.scripts.list(), api.scripts.globals()]); } catch (e) { toast(cleanErr(e), true); }
    render();
  }
  const toggleTag = t => { activeTags[activeTags.has(t) ? 'delete' : 'add'](t); render(); };

  function renderTags() {
    const counts = new Map();
    for (const x of shown()) for (const t of x.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
    for (const t of activeTags) if (!counts.has(t)) activeTags.delete(t);
    q('.sc-tagmode').hidden = activeTags.size < 2; // AND/OR only matters with two or more tags picked
    q('.sc-tags').replaceChildren(
      ...[...counts.keys()].sort().map(t => el('button', {
        className: 'tchip' + (activeTags.has(t) ? ' on' : '') + (osTags?.has(t) ? ' os' : ''), onclick: () => toggleTag(t),
      }, t, el('small', { textContent: counts.get(t) }))),
      ...(activeTags.size ? [el('button', { className: 'tchip clear', textContent: '✕ Clear', onclick: () => { activeTags.clear(); render(); } })] : []));
  }

  function render() {
    osTags = osScriptTags(targets());
    renderTags();
    const f = q('.sc-filter').value.toLowerCase();
    let list = shown()
      .filter(x => !f || `${x.name} ${x.description} ${x.command} ${(x.tags || []).join(' ')}`.toLowerCase().includes(f))
      .filter(tagMatch);
    if (sortMode === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    if (sortMode === 'recent') { const lr = lastRun(); list = [...list].sort((a, b) => (lr[b.id] || 0) - (lr[a.id] || 0)); }
    const canDrag = sortMode === 'manual' && !f && !activeTags.size;
    q('.sc-hint').textContent = sortMode !== 'manual' ? '' : canDrag ? 'Drag ⋮⋮ to change the order.' : 'Clear the search and tag filters to drag scripts into a new order.';
    q('.sc-list').replaceChildren(...list.map(x => {
      const nVars = Object.keys(x.vars || {}).length;
      const isBuiltin = (x.tags || []).includes('built-in');
      const li = el('li', { draggable: canDrag, className: isBuiltin ? 'builtin' : '' },
        el('div', { className: 'sc-head' },
          canDrag ? el('span', { className: 'grip', textContent: '⋮⋮' }) : null,
          isBuiltin ? el('span', { className: 'bi-badge', textContent: '🧰' }) : null,
          el('b', { textContent: x.name }), teamBadge(x),
          x.root ? el('span', { textContent: '🔒' }) : null,
          x.confirm ? el('span', { textContent: '⏎' }) : null,
          x.powershell ? el('span', { className: 'muted', textContent: 'PS' }) : null,
          nVars ? el('span', { className: 'muted', textContent: `{{${nVars}}}` }) : null,
          el('span', { className: 'grow' }),
          canEdit(x) ? iconBtn('✎', '', () => editScript(x)) : null,
          ...teamBtns('script', x, load),
          canEdit(x) ? iconBtn('🗑', '', () => deleteScript(x), 'icon danger') : null,
          run ? iconBtn('▶ Run', '', () => runScript(x), 'primary sm') : null),
        x.description ? el('small', { textContent: x.description }) : null,
        el('code', { className: 'mono', textContent: x.command.split('\n')[0] + (x.command.includes('\n') ? ' …' : '') }),
        x.tags?.length ? el('div', { className: 'sc-tagrow' }, ...x.tags.map(t => el('span', {
          className: 'tag' + (activeTags.has(t) ? ' on' : ''), textContent: t,
          onclick: e => { e.stopPropagation(); toggleTag(t); },
        }))) : null);
      if (canDrag) {
        li.ondragstart = e => { dragId = x.id; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; };
        li.ondragend = () => { dragId = null; li.classList.remove('dragging'); };
        li.ondragover = e => {
          if (!dragId) return;
          e.preventDefault();
          const r = li.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          li.classList.toggle('drop-after', after);
          li.classList.toggle('drop-before', !after);
        };
        li.ondragleave = () => li.classList.remove('drop-after', 'drop-before');
        li.ondrop = async e => {
          e.preventDefault();
          const after = li.classList.contains('drop-after');
          li.classList.remove('drop-after', 'drop-before');
          if (!dragId || dragId === x.id) return;
          const ids = scripts.map(y => y.id).filter(id => id !== dragId);
          ids.splice(ids.indexOf(x.id) + (after ? 1 : 0), 0, dragId);
          scripts = ids.map(id => scripts.find(y => y.id === id));
          render();
          try { await api.scripts.reorder(ids); } catch (err) { toast(cleanErr(err), true); load(); }
        };
      }
      return li;
    }));
  }
  q('.sc-sort').onchange = () => { sortMode = q('.sc-sort').value; setPref('scriptSort', sortMode); render(); };
  q('.sc-restore').onclick = async () => {
    const n = await api.scripts.restoreBuiltins();
    toast(n ? `Restored ${n} built-in script${n === 1 ? '' : 's'}` : 'All built-in scripts are already in your list.');
    load();
  };
  // run(keysFor): keysFor(serverId) gives the keys with that server's environment filled in.
  function runScript(x) {
    try { localStorage.setItem('scriptLastRun', JSON.stringify({ ...lastRun(), [x.id]: Date.now() })); } catch { /* ignore */ }
    const miss = new Set();
    run(sid => {
      const { text, missing } = fillVars(x.command, x.vars || {}, globalVars, envVarsFor(sid), envByKey());
      missing.forEach(k => miss.add(k));
      return scriptKeys(text, x);
    });
    if (miss.size) toast(`Not defined, left as is: ${[...miss].map(k => `{{${k}}}`).join(' ')}`, true);
  }
  function editScript(x = {}) {
    const f = $('#scriptForm');
    f.reset();
    for (const k of ['id', 'name', 'description', 'command']) f.elements[k].value = x[k] || '';
    f.elements.root.checked = !!x.root;
    f.elements.confirm.checked = !!x.confirm;
    f.elements.powershell.checked = !!x.powershell;
    f.elements.tags.value = (x.tags || []).join(', ');
    f.elements.localVars.value = varsText(x.vars);
    f.elements.globalVars.value = varsText(globalVars);
    const globalsBefore = f.elements.globalVars.value;
    // which {{names}} the command uses and whether each one has a value
    const varHint = () => {
      // environment: the switcher's (or Local); the real one is the target server's, at run time
      const { missing } = fillVars(f.elements.command.value, parseVars(f.elements.localVars.value), parseVars(f.elements.globalVars.value), envVarsFor(null), envByKey());
      const used = [...new Set([...f.elements.command.value.matchAll(/\{\{\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\}\}/g)].map(m => m[1]))];
      $('#scriptVarHint').textContent = !used.length ? 'Use {{name}} in the script to insert a variable.'
        : `Uses: ${used.join(', ')}` + (missing.length ? ` · not defined: ${missing.join(', ')}` : ' · all defined ✓');
      $('#scriptVarHint').className = 'hint' + (missing.length ? ' warn' : '');
    };
    f.elements.command.oninput = f.elements.localVars.oninput = f.elements.globalVars.oninput = varHint;
    varHint();
    // Ask AI: shows a proposal; "Apply to form" fills the script (name/description/tags only when empty).
    const out = $('#scriptAiOut');
    out.hidden = true;
    $('#scriptAiQ').value = '';
    const ask = async () => {
      const btn = $('#scriptAiBtn');
      btn.disabled = true;
      btn.textContent = '✦ Thinking…';
      try {
        const e = f.elements;
        const r = await api.ai.script({ request: $('#scriptAiQ').value.trim(),
          script: { name: e.name.value, description: e.description.value, command: e.command.value, vars: parseVars(e.localVars.value) },
          globals: Object.keys(parseVars(e.globalVars.value)) });
        const apply = () => {
          e.command.value = r.command;
          e.localVars.value = varsText({ ...parseVars(e.localVars.value), ...r.localVars });
          if (!e.name.value.trim()) e.name.value = r.name;
          if (!e.description.value.trim()) e.description.value = r.description;
          if (!e.tags.value.trim()) e.tags.value = r.tags.join(', ');
          e.root.checked = r.root;
          varHint();
          out.hidden = true;
          toast('Applied — review it before saving');
        };
        out.replaceChildren(
          el('div', { className: 'aiOutHead' }, el('b', { textContent: '✦ AI proposal' }), el('span', { className: 'aiRisk risk-' + r.risk, textContent: `risk: ${r.risk}` }),
            el('span', { className: 'grow' }), el('button', { type: 'button', className: 'sm primary', textContent: 'Apply to form', onclick: apply }),
            iconBtn('×', 'Close', () => { out.hidden = true; })),
          el('div', { className: 'aiOutBody' }, // plain text: model output is never rendered as HTML
            el('div', { textContent: r.explanation }),
            el('pre', { className: 'mono', textContent: r.command }),
            Object.keys(r.localVars).length ? el('div', { className: 'muted', textContent: 'Local variables: ' + varsText(r.localVars).replace(/\n/g, ' · ') }) : ''));
      } catch (err) {
        out.replaceChildren(el('div', { className: 'aiOutBody aiError' }));
        showAiError(out.firstChild, err);
      }
      out.hidden = false;
      btn.disabled = false;
      btn.textContent = '✦ Ask AI';
    };
    $('#scriptAiBtn').onclick = ask;
    // Enter would submit the form (closing the dialog): ask instead.
    $('#scriptAiQ').onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); ask(); } };
    // existing tags as one-click chips
    const all = [...new Set(scripts.flatMap(y => y.tags || []))].sort();
    $('#scriptTagPick').replaceChildren(...all.map(t => el('button', {
      type: 'button', className: 'tchip', textContent: t,
      onclick: () => {
        const cur = f.elements.tags.value.split(',').map(y => y.trim()).filter(Boolean);
        if (!cur.includes(t)) f.elements.tags.value = [...cur, t].join(', ');
      },
    })));
    const dlg = $('#scriptDlg');
    dlg.returnValue = '';
    dlg.showModal();
    dlg.addEventListener('close', async () => {
      if (dlg.returnValue !== 'save') return;
      const e = f.elements;
      try {
        await api.scripts.save({ id: e.id.value || undefined, name: e.name.value, description: e.description.value, command: e.command.value,
          tags: e.tags.value, root: e.root.checked, confirm: e.confirm.checked, powershell: e.powershell.checked, vars: parseVars(e.localVars.value) });
        if (e.globalVars.value !== globalsBefore) await api.scripts.setGlobals(parseVars(e.globalVars.value));
        load();
      } catch (err) { toast(cleanErr(err), true); }
    }, { once: true });
  }
  async function deleteScript(x) {
    if (!confirm(`Delete script "${x.name}"?`)) return;
    await api.scripts.delete(x.id);
    load();
  }
  q('.sc-refresh').onclick = load;
  q('.sc-add').onclick = () => editScript();
  q('.sc-help').onclick = () => api.help.manual('scripting');
  q('.sc-filter').oninput = render;
  q('.sc-up').onclick = async () => {
    try { const n = await api.scripts.import(); if (n) toast(`Imported ${n} script${n === 1 ? '' : 's'}`); load(); }
    catch (e) { toast(`Import failed: ${cleanErr(e)}`, true); }
  };
  q('.sc-down').onclick = async () => {
    try { const f = await api.scripts.export(); if (f) toast(`Exported to ${f}`); }
    catch (e) { toast(cleanErr(e), true); }
  };
  return { load, render };
}

// ================= home: Scripts module =================
let homeScriptsPanel;
function homeScripts() {
  if (homeScriptsPanel) return homeScriptsPanel;
  const box = $('#scriptsTpl').content.firstElementChild.cloneNode(true);
  box.classList.add('full');
  box.querySelector('.sc-close').hidden = true;
  $('#scriptsView').append(box);
  return (homeScriptsPanel = makeScriptsPanel(box)); // managing only: Run lives in terminals
}
$('#srvImport').onclick = async () => {
  try { const n = await api.servers.import(); if (n) { toast(`Imported ${n} server${n === 1 ? '' : 's'}`); await refreshServers(); renderServers(); } }
  catch (e) { toast(e.message, true); }
};
$('#srvExport').onclick = async () => {
  const count = e => servers.filter(s => envOfServer(s) === e.id).length;
  const list = featureOn('envs') ? envs.list.filter(count) : [];
  let envId = '';
  if (list.length) { // everything, or one environment
    const pick = await api.menu([
      { id: 'all', label: `Export all your servers (${servers.filter(s => !s.team).length})…`, enabled: servers.some(s => !s.team) },
      { sep: true }, { id: 'h', label: 'Export one environment:', enabled: false },
      ...list.map(e => ({ id: 'env:' + e.id, label: `${envIcon(e)} ${e.name} (${count(e)})…` })),
    ]);
    if (!pick) return;
    if (pick !== 'all') envId = pick.slice(4);
  }
  try { const f = await api.servers.export(envId); if (f) toast(`Exported to ${f}`); } catch (e) { toast(e.message, true); }
};
$('#scriptsManual').onclick = () => api.help.manual('scripting');

// ================= home: Broadcast module =================
// One terminal per pane (saved servers or localhost); keys typed in a checked pane go to every checked pane.
const bcast = { panes: [], localNo: 0, scripts: null, mini: false };
const bcastUp = p => !!p.t?.id && !p.failed;
const bcastTargets = () => bcast.panes.filter(p => p.t?.id && p.chk.checked && !p.el.hidden); // filtered-out terminals receive nothing
function bcastSend(from, d) {
  for (const p of $('#bcastOn').checked && from.chk.checked ? bcastTargets() : [from]) if (p.t?.id) api.ssh.write(p.t.id, d);
}
function paintBcast() {
  const n = bcast.panes.length, on = bcast.panes.filter(p => p.chk.checked).length;
  $('#bcastBadge').textContent = n ? `${on} of ${n} receiving` : '';
  const fl = $('#bcastFilter').value;
  for (const p of bcast.panes) p.el.hidden = fl !== 'all' && bcastUp(p) !== (fl === 'up');
  const up = bcast.panes.filter(bcastUp).length;
  $('#bcastConn').replaceChildren(...(n ? [el('span', { className: 'ok', textContent: `● ${up} connected` }), ' · ', el('span', { className: up < n ? 'error' : 'muted', textContent: `● ${n - up} disconnected` })] : []));
  $('#bcastGrid').querySelector('.empty').hidden = n > 0;
  $('#bcastAll').checked = n > 0 && on === n;
  if (bcast.scripts && !bcast.scripts.box.hidden) bcast.scripts.panel.render(); // the OS filter follows the checked terminals
  const bad = bcast.panes.filter(p => p.failed).length;
  $('#bcastReconn').hidden = !bad;
  $('#bcastReconn').replaceChildren(el('span', { className: 'reic', textContent: '⟳' }), ` Reconnect all (${bad})`);
  $('#bcastAll').indeterminate = on > 0 && on < n;
  for (const p of bcast.panes) p.el.classList.toggle('on', p.chk.checked && $('#bcastOn').checked);
  bcastSave();
}
// Keep after restart: the pane list lives in localStorage; restored panes wait for Reconnect all.
const bcastKeepOn = () => { try { return localStorage.getItem('bcastKeep') === 'on'; } catch { return false; } };
function bcastSave() {
  try {
    localStorage.setItem('bcastKeep', $('#bcastKeep').checked ? 'on' : 'off');
    localStorage.setItem('bcastPanes', JSON.stringify($('#bcastKeep').checked
      ? bcast.panes.map(p => ({ id: p.s.local ? LOCAL : p.s.id, name: p.s.name, on: p.chk.checked })) : []));
  } catch { /* not remembered */ }
}
$('#bcastKeep').checked = bcastKeepOn();
$('#bcastKeep').onchange = bcastSave;
function bcastRestore() {
  if (!bcastKeepOn()) return;
  let list = [];
  try { list = JSON.parse(localStorage.getItem('bcastPanes')) || []; } catch { /* nothing to reopen */ }
  for (const x of list) {
    const s = x.id === LOCAL ? { ...LOCAL_SERVER, name: x.name } : servers.find(y => y.id === x.id);
    if (!s) continue;
    if (s.local) bcast.localNo = Math.max(bcast.localNo, +x.name.split(' ')[1] || 0);
    bcastAddPane(s, { connect: false, on: x.on });
  }
}
// Minimized view: small panes and tiny text; double-click one to enlarge it (one at a time).
const bcastFont = p => {
  if (!p.t) return;
  p.t.term.options.fontSize = bcast.mini && !p.el.classList.contains('big') ? MINI_FONT : appear.termSize;
  p.t.refit();
};
function bcastMini() {
  $('#bcastGrid').classList.toggle('mini', bcast.mini);
  for (const p of bcast.panes) { p.el.classList.remove('big'); bcastFont(p); }
}
const setBcastMini = on => {
  bcast.mini = on;
  $('#bcastShrink').classList.toggle('on', on);
  $('#bcastNormal').classList.toggle('on', !on);
  bcastMini();
};
$('#bcastShrink').onclick = () => setBcastMini(true);
$('#bcastNormal').onclick = () => setBcastMini(false);
function bcastEnlarge(pane) {
  if (!bcast.mini) return;
  const on = !pane.el.classList.contains('big');
  for (const p of bcast.panes) if (p.el.classList.contains('big')) { p.el.classList.remove('big'); bcastFont(p); }
  pane.el.classList.toggle('big', on);
  bcastFont(pane);
  if (on) { pane.el.scrollIntoView({ block: 'nearest' }); pane.t?.term.focus(); }
}
$('#bcastOn').onchange = paintBcast;
// Select all: checked when every terminal receives, dash when only some do.
$('#bcastAll').onchange = e => { for (const p of bcast.panes) if (!p.el.hidden) p.chk.checked = e.target.checked; paintBcast(); };
$('#bcastFilter').onchange = paintBcast;
$('#bcastCloseAll').onclick = () => { if (bcast.panes.length && confirm(`Close all ${bcast.panes.length} terminals?`)) [...bcast.panes].forEach(bcastClose); };
$('#bcastCloseDown').onclick = () => [...bcast.panes].filter(p => !bcastUp(p) && !p.busy).forEach(bcastClose); // connecting ones are left alone
// Add server: a tree of groups (native <details>), filtered by every field; stays open to add several.
function bcastOptions() {
  const f = $('#bcastQ').value.trim().toLowerCase();
  const hit = s => !f || [s.name, s.host, s.username, groupText(s), s.details, s.port, ...tagsOf(s)].join(' ').toLowerCase().includes(f);
  const node = g => {
    const list = arrangeServers(membersOf(g).filter(s => (g !== UNGROUPED || inEnv(s)) && hit(s)).sort((a, b) => a.name.localeCompare(b.name)));
    if (!list.length) return null;
    return el('details', { open: true }, tintGroup(el('summary', {}, el('span', { textContent: g }), el('small', { textContent: list.length }),
      el('button', { type: 'button', className: 'bcall', textContent: 'Add all', title: `Add every server of ${g} (the ones already added are skipped)`,
        onclick: e => { e.preventDefault(); e.stopPropagation(); for (const s of list) if (!bcast.panes.some(p => p.s.id === s.id)) bcastAddPane(s); } })), g === UNGROUPED ? '' : g),
      ...subGroups(g, envs.parents).map(node).filter(Boolean),
      ...list.filter(s => groupOf(s) === g).map(s => el('button', { type: 'button', className: 'bcitem', onclick: () => bcastAddPane(s) },
        el('b', { textContent: s.name }), el('small', { className: 'mono', textContent: `${s.username || ''}@${s.host}` }))));
  };
  const tree = groupNames().filter(n => !envs.parents[n]).map(node).filter(Boolean);
  $('#bcastTree').replaceChildren(...(tree.length ? tree : [el('p', { className: 'muted', textContent: 'No matching servers.' })]));
}
$('#bcastQ').oninput = bcastOptions;
$('#bcastQ').onkeydown = e => { if (e.key === 'Escape') $('#bcastMenu').hidden = true; };
$('#bcastAddBtn').onclick = () => {
  $('#bcastMenu').hidden = !$('#bcastMenu').hidden;
  if ($('#bcastMenu').hidden) return;
  bcastOptions();
  $('#bcastQ').focus();
};
onDocs('mousedown', e => { if (!e.target.closest('.bcadd')) $('#bcastMenu').hidden = true; });
$('#bcastLocal').onclick = () => bcastAddPane({ ...LOCAL_SERVER, name: `localhost ${++bcast.localNo}` });

function bcastAddPane(s, { connect = true, on = true } = {}) {
  const host = el('div', { className: 'xhost' });
  const chk = el('input', { type: 'checkbox', checked: on });
  const status = el('small', { className: 'muted' });
  const reBtn = iconBtn('⟳', 'Reconnect this terminal', () => pane.connect(), 'x re');
  const pane = { s, chk, connId: null, t: null, failed: false };
  pane.setStatus = (text, cls = 'muted') => { status.textContent = text; status.className = cls; };
  // Connection failed or dropped, or the shell ended: counted by "Reconnect failed".
  pane.fail = (msg, cls = 'failed') => {
    pane.failed = true;
    pane.setStatus(msg, cls === 'failed' ? 'error' : 'muted');
    pane.el.classList.add(cls);
    paintBcast();
  };
  // (Re)connect in place: the pane, its position and its checkbox stay; the terminal starts fresh.
  pane.connect = async () => {
    pane.t?.dispose();
    pane.t = null;
    if (pane.connId && !s.local) api.ssh.disconnect(pane.connId);
    pane.connId = null;
    pane.failed = false;
    pane.el.classList.remove('failed', 'idle');
    pane.setStatus('connecting…');
    pane.busy = true;
    paintBcast();
    let connId;
    try { connId = await api.ssh.connect(s.id); } catch (e) { pane.busy = false; return bcast.panes.includes(pane) && pane.fail(`failed: ${cleanErr(e)}`); }
    pane.busy = false;
    if (!bcast.panes.includes(pane)) return s.local || api.ssh.disconnect(connId); // closed while connecting
    pane.connId = connId;
    pane.setStatus(s.local ? 'this computer' : `${s.username}@${s.host}`);
    pane.t = makeTerm(host, connId, undefined, s.local ? LOCAL : s.id, { input: d => bcastSend(pane, d) });
    bcastFont(pane);
    pane.t.ready.then(paintBcast); // the shell id arrives a moment after the terminal is created
  };
  chk.onchange = paintBcast;
  pane.el = el('section', { className: 'bcpane' },
    tintGroup(el('header', { title: 'Drag to reorder · double-click (Minimized) to enlarge' }, s.local ? el('span', { className: 'av up', title: 'This computer' }) : avMark(s.id, 'server'),
      el('label', { className: 'chk', title: 'Receive broadcast keystrokes and scripts' }, chk, el('b', { textContent: s.name })),
      status, el('span', { className: 'grow' }), reBtn, iconBtn('×', 'Close this terminal', () => bcastClose(pane), 'x')), s.local ? '' : s.group || ''),
    host);
  // Draggable only while the title bar is held, so text selection in the terminal still works.
  pane.el.firstElementChild.onmousedown = () => { pane.el.draggable = true; };
  pane.el.addEventListener('dragend', () => { pane.el.draggable = false; });
  pane.el.addEventListener('mouseup', () => { pane.el.draggable = false; });
  pane.el.addEventListener('dblclick', e => { if (!e.target.closest('button, label')) bcastEnlarge(pane); });
  $('#bcastGrid').append(pane.el);
  bcast.panes.push(pane);
  paintAvail();
  if (connect) return pane.connect();
  pane.fail('not connected', 'idle');
}
function bcastClose(pane) {
  bcast.panes.splice(bcast.panes.indexOf(pane), 1);
  pane.t?.dispose();
  if (pane.connId && !pane.s.local) api.ssh.disconnect(pane.connId);
  pane.el.remove();
  paintBcast();
}
// Order: drag title bars, or sort by group (Home's group order, localhost last). Kept with Keep after restart.
const bcastReorder = () => { bcast.panes.sort((a, b) => [...$('#bcastGrid').children].indexOf(a.el) - [...$('#bcastGrid').children].indexOf(b.el)); paintBcast(); };
dragReorder($('#bcastGrid'), '.bcpane', bcastReorder);
$('#bcastSort').onchange = e => {
  const by = e.target.value;
  e.target.value = ''; // back to the label so the same order can be applied again
  const order = groupNames();
  const num = (x, y) => x.localeCompare(y, undefined, { numeric: true });
  const up = p => (avail[p.s.id]?.server === 'up' ? 0 : avail[p.s.id] ? 1 : 2); // up, down, unknown
  const key = {
    group: p => (p.s.local ? order.length : order.indexOf(groupOf(p.s))),
    avail: up,
  }[by] || (() => 0);
  const cmp = {
    name: (a, b) => num(a.s.name, b.s.name),
    ip: (a, b) => num(a.s.host || '', b.s.host || ''),
  }[by] || ((a, b) => num(a.s.name, b.s.name));
  // localhost has no IP/availability: always last
  for (const p of [...bcast.panes].sort((a, b) => (a.s.local - b.s.local) || key(a) - key(b) || cmp(a, b))) $('#bcastGrid').append(p.el);
  bcastReorder();
};
$('#bcastHelp').onclick = () => api.help.manual('broadcast');
$('#bcastReconn').onclick = () => { for (const p of bcast.panes) if (p.failed) p.connect(); };
// Scripts run on every checked terminal (whether or not keystroke broadcast is on).
$('#bcastScripts').onclick = () => {
  if (!bcast.scripts) {
    const box = $('#scriptsTpl').content.firstElementChild.cloneNode(true);
    $('#bcastView .bcbody').append(box);
    box.querySelector('.sc-close').onclick = () => { box.hidden = true; $('#bcastScripts').classList.remove('on'); };
    bcast.scripts = { box, panel: makeScriptsPanel(box, { targets: () => bcastTargets().map(p => servers.find(x => x.id === p.s.id) || p.s), run: keys => {
      const list = bcastTargets();
      if (!list.length) return toast('No checked terminal is connected.', true);
      for (const p of list) api.ssh.write(p.t.id, keys(p.s?.id));
      toast(`Sent to ${list.length} terminal${list.length === 1 ? '' : 's'}`);
    } }) };
    bcast.scripts.box.hidden = true;
  }
  const { box, panel } = bcast.scripts;
  box.hidden = !box.hidden;
  $('#bcastScripts').classList.toggle('on', !box.hidden);
  if (!box.hidden) panel.load();
};

// ================= server page =================
const tailHandlers = new Map(); // tailId -> { data(chunk), end() }
const xferHandlers = new Map(); // xferId -> progress handler (File Manager transfers)
api.sftp.onProgress((id, p) => xferHandlers.get(id)?.(p));
api.logs.onData((id, d) => tailHandlers.get(id)?.data(d));
api.logs.onEnd(id => { tailHandlers.get(id)?.end(); tailHandlers.delete(id); });

// A changed host key was accepted automatically: say so (and how to tell it apart from a problem).
api.ssh.onHostKeyReplaced((serverId, k) => {
  const short = f => (f ? f.slice(0, 16) + '…' : '?');
  toast(k.moved
    ? `${k.name}: saved host key updated for the new address ${k.store.addr}.`
    : `⚠ ${k.name}: the server's host key changed (${short(k.oldFp)} → ${short(k.store.fp)}) and was accepted. ` +
      'Expected after reinstalling the server or its SSH service; if not, check the server.', !k.moved);
});

api.ssh.onConnClosed((connId, msg) => {
  for (const v of views.values()) if (v.connId === connId) v.disconnected(msg);
  for (const p of bcast.panes) if (p.connId === connId) p.fail(`disconnected${msg ? ': ' + msg : ''}`);
});

async function closeServer(serverId) {
  const v = views.get(serverId);
  if (!v || !(await recFinish(v.recs(), `Close ${v.server.name}`)) || !views.has(serverId)) return;
  const f = v.frame;
  v.dispose();
  views.delete(serverId);
  paintReconnect();
  pruneTabGroups();
  saveTabs();
  if (f) tidyFrame(f); else show('home');
}

// Right-click on a server tab.
// ---- application status and notifications of one server (info panel and the server's Applications module) ----
const APP_OS_NAME = { linux: 'Linux', macos: 'macOS', windows: 'Windows', unix: 'Unix' };
const agoShort = at => { const d = Math.round((Date.now() - at) / 1000); return d < 60 ? 'now' : d < 3600 ? `${Math.floor(d / 60)}m` : d < 86400 ? `${Math.floor(d / 3600)}h` : `${Math.floor(d / 86400)}d`; };
const appMeta = i => [i.version && 'v' + i.version, i.port === true && 'port open', i.port === false && 'port closed', i.httpCode != null && 'HTTP ' + i.httpCode,
  i.processes && Object.entries(i.processes).map(([n, c]) => `${n} (${c})`).join(' '),
  i.services && Object.entries(i.services).map(([n, st]) => `${n} ${st}`).join(' '),
  i.installed === null ? 'not installed' : i.installed && `${i.installed.name} ${i.installed.version}`].filter(Boolean).join(' · ');
// Event time: relative within the hour, then the clock time and dd/mm.
const noteWhen = at => {
  if (Date.now() - at < 3600000) return agoShort(at) === 'now' ? 'just now' : `${agoShort(at)} ago`;
  const d = new Date(at), p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())} ${p(d.getDate())}/${p(d.getMonth() + 1)}`;
};
// One line per app: status pill, name, what was found, age; optional Check now.
function appStatusRows(s, names, onCheck) {
  return Object.entries(s.appInfo || {}).map(([id, i]) => el('div', { className: 'arow', title: [i.path && `Path: ${i.path}`, i.at && `Checked ${new Date(i.at).toLocaleString()}`].filter(Boolean).join('\n') },
    el('span', { className: 'apill ' + (i.status || 'none'), textContent: i.status || 'unknown' }),
    el('span', { className: 'amain' }, el('b', { textContent: names[id] || id }), el('small', { textContent: appMeta(i) })),
    el('small', { className: 'aago', textContent: i.at ? agoShort(i.at) : '' }),
    onCheck ? iconBtn('⟳', 'Check now', () => onCheck(id), 'icon') : null));
}
// Newest first: unread dot (colored by level), title, body, age. Full time and text in the tooltip.
// after(): repaint once a single notification was marked read / cleared (hover buttons; none = read-only list).
const noteRows = (s, names, max = 100, after) => (s.notifications || []).slice(0, max).map(n => el('div', { className: `nrow ${n.level || 'info'}${n.read ? '' : ' unread'}`,
  title: [new Date(n.at).toLocaleString(), names[n.appId], n.title, n.body].filter(Boolean).join('\n') },
  el('span', { className: 'ndot' }), el('span', { className: 'ntext' }, el('b', { textContent: n.title || '' }), n.body ? el('small', { textContent: n.body }) : null),
  el('small', { className: 'nago', textContent: agoShort(n.at) }),
  after ? el('span', { className: 'nacts' },
    n.read ? null : iconBtn('✓', 'Mark as read', async () => { await api.servers.markRead(s.id, 'read', n.id); after(); }, 'icon'),
    iconBtn('✕', 'Clear this notification', async () => { await api.servers.markRead(s.id, 'clear', n.id); after(); }, 'icon')) : null));
const noteActions = (s, after) => [iconBtn('Mark read', 'Mark all as read', async () => { await api.servers.markRead(s.id, 'read'); after(); }, 'linkbtn'),
  iconBtn('Clear', 'Delete all notifications', async () => { await api.servers.markRead(s.id, 'clear'); after(); }, 'linkbtn')];
const appNames = async () => Object.fromEntries(((await api.apps.list().catch(() => null))?.apps || []).map(x => [x.id, x.name]));

// Key/value table of one server (tree right-click "Get server details" and the All Servers side panel).
async function detailsTable(s) {
  // OS info lands in the background after connecting, so read the saved entry fresh.
  s = (await api.servers.list().catch(() => [])).find(x => x.id === s.id) || s;
  const a = avail[s.id], e = envById(envOfServer(s));
  const field = (k, v) => v ? el('div', { className: 'dfield' }, el('span', { className: 'dk', textContent: k }), el('span', { className: 'dv mono', textContent: String(v) })) : null;
  // Filled in by the first SSH connection (the OS is read then): until then show "Unknown" with an explanation.
  const learned = (k, v) => {
    if (v) return field(k, v);
    const note = el('div', { className: 'dnote', hidden: true, textContent: 'This is read from the server when you connect to it, so it is only updated after the first connection (and refreshed on later ones).' });
    const info = iconBtn('i', 'Why is this unknown?', () => { note.hidden = !note.hidden; }, 'dinfo');
    return el('div', { className: 'dfield' }, el('span', { className: 'dk' }, k, info),
      el('span', { className: 'dv unk' }, el('i', { textContent: 'Unknown' })), note);
  };
  // "Detected" = when the OS was last read (on connect). The info explains that and shows the keep alive policy.
  const policy = (await api.settings.get().catch(() => null))?.avail;
  const detected = v => {
    const note = el('div', { className: 'dnote', hidden: true },
      el('p', { textContent: 'The OS and kernel are read from the server when you connect, so they are only updated after a connection.' }),
      el('p', { textContent: 'Keep alive policy: ' + (!policy ? 'unknown' : policy.on ? `checking every ${policy.intervalSec} s (a quick connect to the SSH / desktop port).` : 'background checking is off.') }),
      el('button', { type: 'button', className: 'sm', textContent: 'Open Settings → Keep alive', onclick: async () => { await openSettings(); settingsTab('avail'); } }));
    const info = iconBtn('i', 'About this value and the keep alive policy', () => { note.hidden = !note.hidden; }, 'dinfo');
    return el('div', { className: 'dfield' }, el('span', { className: 'dk' }, 'Detected', info),
      el('span', { className: 'dv' + (v ? ' mono' : ' unk') }, v ? el('span', { textContent: v }) : el('i', { textContent: 'Unknown' })), note);
  };
  const sec = (title, ...items) => el('section', { className: 'dsec' }, el('h6', { textContent: title }), ...items);
  const secA = (title, acts, ...items) => el('section', { className: 'dsec' }, el('h6', {}, el('span', { textContent: title }), el('span', { className: 'h6acts' }, ...acts)), ...items);
  // Applications / Notifications (feature 'apps'): one compact line each; the server's Applications module has the full view.
  let appsSecs = [];
  if (featureOn('apps') && api.apps && !s.local) {
    const names = await appNames(), rows = appStatusRows(s, names), unread = (s.notifications || []).filter(n => !n.read).length;
    const notes = noteRows(s, names, 6, () => after()), more = (s.notifications || []).length - notes.length;
    const after = () => { refreshServers(); paintSrvPanel(); views.get(s.id)?.paintMute?.(); views.get(s.id)?.paintApps?.(); };
    appsSecs = [
      rows.length ? sec('Applications', el('div', { className: 'alist' }, ...rows)) : null,
      notes.length ? secA(`Notifications${unread ? ` · ${unread} new` : ''}`, noteActions(s, after), el('div', { className: 'nlist' }, ...notes),
        more > 0 ? el('small', { className: 'nmore', textContent: `+${more} more in the server's Applications module` }) : null) : null,
    ];
  }
  const state = !a ? ['none', 'Not checked yet'] : a.server === 'up' ? ['up', 'Reachable'] : ['down', 'Not reachable'];
  const table = el('div', { className: 'dpanel' },
    el('div', { className: 'dstate ' + state[0], title: a ? `Checked ${new Date(a.at).toLocaleString()}` : '' }, el('span', { className: 'av ' + state[0] }), state[1],
      s.local ? null : el('span', { className: 'proto ' + typeOf(s), textContent: typeOf(s).toUpperCase() })),
    sec('Connection', field('Host', s.host), field('User', s.username), field('Port', s.port), field('Notifications', isMuted(s.id) ? '🔇 Muted' : '🔔 On')),
    sec('Organization', field('Group', groupText(s)), field('Environment', e && `${envIcon(e)} ${e.name}`), field('Tags', tagsOf(s).join(', '))),
    s.local ? null : sec('System', learned('OS', s.osInfo || s.os), featureOn('apps') && s.osFlavor ? field('Detected OS', [s.os, s.osFlavor + (s.osLike ? ` (like ${s.osLike})` : ''), s.osVersion].filter(Boolean).join(' · ')) : null, learned('Kernel', s.kernel), detected(s.osAt && new Date(s.osAt).toLocaleString())),
    ...appsSecs,
    s.details ? sec('Notes', el('p', { className: 'dnotes', textContent: s.details })) : null);
  return { s, table };
}
async function serverDetails(s) {
  const d = await detailsTable(s);
  ask({ title: d.s.name, ok: 'Close', body: d.table });
}
const copyText = t => navigator.clipboard.writeText(t).then(() => toast(`Copied ${t}`), err => toast(cleanErr(err), true));
async function closeTabs(list) {
  const cur = shownId;
  if (!(await recFinish(list.flatMap(x => views.get(x)?.recs() || []), 'Close tabs'))) return;
  for (const x of list) await closeServer(x);
  if (views.has(cur)) show(cur, true);
}
// Tab menu's desktop item, by the server's OS (RDP for Windows, Screen Sharing for macOS / Linux).
const desktopLabel = s => (rdpBusy(s.id) ? 'Show Remote Desktop' : typeOf(s) === 'rdp' || s.os === 'windows' ? 'Open Remote Desktop (RDP)'
  : s.os === 'macos' ? 'Open Screen Sharing' : s.os ? 'Open Screen Sharing (VNC)' : 'Open Remote Desktop / Screen Sharing');
async function tabMenu(sid) {
  const v = views.get(sid), s = servers.find(x => x.id === sid) || v.server;
  const ids = v.frame ? frameTabIds(v.frame) : tabIds(), i = ids.indexOf(sid), failed = failedViews().length, tg = tabGroupOf(sid);
  const pick = await api.menu(menuOrder([
    { id: 'win', label: v.frame ? 'Move back to main window' : 'Open in new window' },
    ...(v.frame ? [] : [{ id: 'tgNew', label: 'New tab group…' }]),
    ...(v.frame ? [] : tabGroups.list.filter(g => g !== tg)).map(g => ({ id: 'tg:' + g.id, label: `Move to tab group "${g.name}"` })),
    ...(tg ? [{ id: 'tgOut', label: `Remove from tab group "${tg.name}"` }] : []),
    { sep: true },
    ...(s.local ? [] : [{ id: 'desktop', label: desktopLabel(s) }, { sep: true }]),
    { id: 'edit', label: 'Edit Server', enabled: !s.local },
    { id: 'refreshName', label: 'Refresh host name', enabled: !!s.autoName && canEdit(s) },
    { sep: true },
    { id: 'copyIp', label: 'Copy host IP', enabled: !s.local && !!s.host },
    { id: 'copyName', label: 'Copy host name' },
    { id: 'info', label: 'Server info' },
    { sep: true },
    { id: 'mute', label: isMuted(sid) ? 'Unmute notifications' : 'Mute notifications' },
    ...(s.group ? [{ id: 'muteGroup', label: allMuted(idsOfGroup(s.group)) ? `Unmute all servers in ${s.group}` : `Mute all servers in ${s.group}` }] : []),
    { sep: true },
    { id: 'recStop', label: `Stop all terminal recordings${v.recs().length ? ` (${v.recs().length})` : ''}`, enabled: !!v.recs().length },
    { sep: true },
    { id: 'reconnect', label: 'Reconnect', enabled: !v.connId || v.failed },
    { id: 'failed', label: `Reconnect failed${failed ? ` (${failed})` : ''}`, enabled: !!failed },
    { sep: true },
    { id: 'close', label: `Close ${s.name}` },
    { id: 'all', label: 'Close all' },
    { id: 'others', label: 'Close other tabs', enabled: ids.length > 1 },
    { id: 'right', label: 'Close tabs to the right', enabled: i < ids.length - 1 },
    { sep: true },
    { id: 'appearance', label: 'Appearance…' },
  ]));
  if (pick?.startsWith('tg:')) return setTabGroup([sid], tabGroups.list.find(g => g.id === pick.slice(3)));
  ({
    win: () => (v.frame ? moveTab(sid, null) : undockTab(sid)),
    tgNew: () => newTabGroupFromTabs(sid),
    tgOut: () => setTabGroup([sid], null),
    edit: () => editServer(s),
    desktop: () => (typeOf(s) === 'rdp' ? openRdp(s) : openDesktop(s)),
    copyIp: () => copyText(s.host),
    refreshName: () => refreshNames([s]),
    copyName: () => copyText(s.name),
    info: () => showServerInfo(s),
    mute: () => setMute([sid], !isMuted(sid)),
    muteGroup: () => setMute(idsOfGroup(s.group), !allMuted(idsOfGroup(s.group))),
    reconnect: () => reconnect(sid),
    failed: () => $('#reconnAll').click(),
    recStop: () => recSave(v.recs()),
    close: () => closeServer(sid),
    all: () => closeTabs(ids),
    others: () => closeTabs(ids.filter(x => x !== sid)),
    right: () => closeTabs(ids.slice(i + 1)),
    appearance: async () => { await openSettings(); settingsTab('appearance'); },
  })[pick]?.();
}

async function openServer(s, { place = true } = {}) { // place: false = keep the tab last (reopening the saved tabs in their order)
  if (views.has(s.id)) return show(s.id);

  const root = $('#serverTpl').content.firstElementChild.cloneNode(true);
  const q = sel => root.querySelector(sel);
  $('#views').append(root);
  const tabEl = el('button', { className: 'tab', draggable: true, onclick: () => show(s.id) },
    el('span', { textContent: '▤ ' + s.name }),
    el('span', { className: 'x', textContent: '×', title: 'Disconnect', onclick: e => { e.stopPropagation(); closeServer(s.id); } }));
  $('#treeTab').before(tabEl); // the + stays right after the last tab

  tabEl.dataset.sid = s.id;
  tabEl.oncontextmenu = e => { e.preventDefault(); tabMenu(s.id); };
  const v = { root, tabEl, connId: null, panel: 'files', server: s, failed: false };
  views.set(s.id, v);
  if (place) placeTab(s);
  layoutTabGroups();
  saveTabs();

  q('.sname').textContent = s.name;
  paintTabs();
  if (s.local) { // only the Terminal module works without SSH
    root.querySelectorAll('.srvbody > .side .navitem').forEach(b => (b.hidden = b.dataset.panel !== 'term'));
    root.classList.add('localsrv');
  }
  q('.saddr').textContent = s.local ? 'This computer (local shell)' : typeOf(s) === 'rdp' // the server page is the SSH side of an RDP entry
    ? `${s.domain ? s.domain + '\\' : ''}${s.username}@${s.host}${s.sshPort && s.sshPort != 22 ? ':' + s.sshPort : ''} (SSH)`
    : `${s.username}@${s.host}${s.port != 22 ? ':' + s.port : ''}`;
  q('.sdetails').textContent = q('.sdetails').title = s.details || '';
  q('.sdetails').hidden = !s.details;
  // OS / kernel in the header: read after the first connection, so look again shortly after connecting
  const paintSys = async () => {
    const cur = (await api.servers.list().catch(() => [])).find(x => x.id === s.id);
    const k = (cur?.kernel || '').split(' ');
    const t = [cur?.osInfo, k[0] && `${k[0]} ${k[2] || ''}`.trim()].filter(Boolean).join(' · ');
    q('.ssys').textContent = t;
    q('.ssys').title = [cur?.osInfo, cur?.kernel].filter(Boolean).join('\n');
    q('.ssys').hidden = !t;
  };
  if (!s.local) { paintSys(); v.paintSys = paintSys; }
  q('.back').onclick = () => show('home');
  // ---- Sniffer tab (feature 'sniffer', snifferpanel.js): tcpdump on the server, live ----
  let sniffPanel;
  v.paintSniffNav = () => {
    const off = !featureOn('sniffer') || !!s.local;
    q('.navitem[data-panel="sniff"]').hidden = off;
    if (off) { sniffPanel?.dispose(); if (v.panel === 'sniff') pickPanel('term'); }
  };
  v.paintSniffNav();
  function loadSniff() { (sniffPanel ||= initSniffer(q('.panel.sniff'), () => v.connId)).load(); }

  const setStatus = (text, cls) => { q('.status').textContent = text; q('.status').className = 'status ' + cls; };

  // ---- side menu ----
  v.pickPanel = name => pickPanel(name); // used by "Open Metrics" from the home Alerts column
  function pickPanel(name) {
    v.panel = name;
    const split = name === 'logs' && v.lsplit; // Logs with a terminal beside / under it
    root.querySelectorAll('.panel').forEach(p => (p.hidden = !p.classList.contains(name) && !(split && p.classList.contains('term'))));
    q('.srvbody').classList.toggle('lsplit-right', split === 'right');
    q('.srvbody').classList.toggle('lsplit-bottom', split === 'bottom');
    root.querySelectorAll('.lsplit').forEach(b => b.classList.toggle('active', b.dataset.split === split));
    root.querySelectorAll('.srvbody > .side .navitem[data-panel]').forEach(b => b.classList.toggle('active', b.dataset.panel === name));
    if (name === 'sapps') v.paintApps?.(); // needs no connection: assign and unassign work on a failed tab too
    if (!v.connId) return;
    if (name === 'term' || split) {
      if (!sessions.length && !v.termOpened) newSession();
      v.termOpened = true;
      requestAnimationFrame(() => active?.t.term.focus());
    }
    if (name === 'files' && !fm.loaded) loadDir('');
    if (name === 'stats') loadStats(); // measure every time the tab is opened
    if (name === 'inv') v.invOpen?.(); // loads the current section the first time
    if (name === 'docker') loadDocker(); // list every time the tab is opened
    if (name === 'screens') loadScreens();
    if (name === 'prl') loadPrl();
    if (name === 'sniff') loadSniff();
  }
  root.querySelectorAll('.srvbody > .side .navitem[data-panel]').forEach(b => (b.onclick = () => pickPanel(b.dataset.panel)));
  root.querySelectorAll('.lsplit').forEach(b => (b.onclick = () => { v.lsplit = v.lsplit === b.dataset.split ? null : b.dataset.split; pickPanel('logs'); }));

  // ---- terminal sessions (tabs) ----
  const sessions = [];
  let active = null, sessNo = 0;

  function newSession(cwd) {
    if (!v.connId) return null;
    const host = el('div', { className: 'xhost' });
    q('.thosts').append(host);
    const sess = { host, title: `Session ${++sessNo}`, srv: s, v };
    const titleEl = el('span', { className: 'ttitle', textContent: sess.title, title: 'Double-click to rename' });
    titleEl.ondblclick = e => { e.stopPropagation(); renameSession(sess, titleEl); };
    sess.tabEl = el('div', { className: 'ttab', draggable: true, onclick: () => activateSession(sess) },
      el('span', { className: 'tdot' }), titleEl,
      iconBtn('×', 'Close session', async () => { if (await recFinish([sess], `Close ${sess.title}`)) closeSession(sess); }, 'x'));
    q('.ttablist').append(sess.tabEl);
    sess.t = makeTerm(host, v.connId, cwd, s.id);
    sess.t.term.onWriteParsed(() => { if (q('.tsearch').value) runSearch(); }); // new output may contain hits
    sessions.push(sess);
    activateSession(sess);
    return sess;
  }

  // ---- terminal search (Current Tab / All Tabs) ----
  let searchTimer = 0;
  function runSearch(jump = false) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const str = q('.tsearch').value, all = q('.tscope').value === 'all';
      let total = 0;
      for (const x of sessions) {
        const n = str && (all || x === active) ? x.t.search(str) : (x.t.clearSearch(), 0);
        x.tabEl.classList.toggle('hit', n > 0 && all);
        x.tabEl.title = n > 0 && all ? `${n} match${n > 1 ? 'es' : ''}` : '';
        if (x === active || all) total += n;
      }
      lastTotal = total;
      showCount(jump && active ? active.t.jump(1) : 0);
    }, jump ? 0 : 200);
  }
  let lastTotal = 0;
  const showCount = n => {
    const str = q('.tsearch').value, mine = active ? active.t.hitCount() : 0;
    q('.tcount').textContent = !str ? '' : !lastTotal ? 'No matches'
      : q('.tscope').value === 'all' ? `${n ? n + ' of ' + mine : mine + ' here'} · ${lastTotal} total` : `${n ? n + ' of ' + mine : mine + ' match' + (mine === 1 ? '' : 'es')}`;
    q('.tprev').disabled = q('.tnext').disabled = !mine;
  };
  const step = dir => active && showCount(active.t.jump(dir));
  q('.tprev').onclick = () => step(-1);
  q('.tnext').onclick = () => step(1);
  q('.tsearch').oninput = () => runSearch(true);
  q('.tscope').onchange = () => runSearch();
  q('.tsearch').onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); }
    if (e.key === 'Escape') { q('.tsearch').value = ''; runSearch(); active?.t.term.focus(); }
  };
  v.focusSearch = () => { q('.tsearch').focus(); q('.tsearch').select(); };
  v.sess = { list: () => sessions, cur: () => active, go: s => activateSession(s) }; // for the tab shortcuts
  v.recs = () => sessions.filter(x => recs.has(x));
  v.paintRec = () => {
    for (const x of sessions) x.tabEl.classList.toggle('rec', recs.has(x));
    const on = !!active && recs.has(active);
    q('.trec').classList.toggle('on', on);
    q('.trec').disabled = !active;
    q('.trec').title = on ? 'Stop recording this session (asks to save it)' : 'Record this session: its text so far plus everything after, until you stop';
  };
  if (s.local) {
    const hp = makeHistPanel(() => active);
    q('.panel.term').prepend(hp);
    hp.close = toggleHistPanel;
    q('.lhnav').hidden = false;
    q('.lhnav').onclick = toggleHistPanel;
    paintHistPanels();
  } else { // other servers: 🕘 on the terminal toolbar opens this server's History; the first open imports its shell history
    const hb = q('.thist');
    let hp = null;
    hb.hidden = false;
    hb.onclick = () => {
      const first = !hp;
      if (first) {
        hp = makeHistPanel(() => active, srvStore(s.id, () => v.connId, s.name));
        hp.classList.add('srv');
        hp.dataset.sid = s.id;
        hp.close = () => hb.click(); // the panel is open and docked, so this hides it
        q('.panel.term').prepend(hp);
      } else if (hp.isUndocked()) return hp.setUndocked(true, false); // in its own window: bring that to the front
      else hp.hidden = !hp.hidden;
      hb.classList.toggle('on', !hp.hidden);
      hb.ariaPressed = String(!hp.hidden);
      if (!hp.hidden) hp.paint();
      if (first) hp.importNow();
    };
  }
  q('.trec').onclick = async () => {
    if (!active) return;
    if (!recs.has(active)) { recStart(active); toast(`Recording ${s.name} / ${active.title}`); }
    else await recFinish([active], 'Stop recording');
  };

  function activateSession(sess) {
    active = sess;
    if (q('.tsearch').value) runSearch();
    for (const x of sessions) {
      x.host.hidden = x !== sess;
      x.tabEl.classList.toggle('active', x === sess);
    }
    q('.tempty').hidden = sessions.length > 0;
    v.paintRec();
    if (sess) requestAnimationFrame(() => sess.t.term.focus());
  }

  function closeSession(sess) {
    if (sess.t.rec) recSave([sess]); // closed without asking (reconnect, …): keep the recording
    sess.t.dispose();
    sess.host.remove();
    sess.tabEl.remove();
    sessions.splice(sessions.indexOf(sess), 1);
    if (active === sess) activateSession(sessions[sessions.length - 1] || null);
    q('.tempty').hidden = sessions.length > 0;
  }

  function renameSession(sess, titleEl) {
    const inp = el('input', { className: 'trename', value: sess.title });
    titleEl.replaceWith(inp);
    inp.focus(); inp.select();
    let done = false;
    const finish = save => {
      if (done) return;
      done = true;
      if (save && inp.value.trim()) sess.title = inp.value.trim();
      titleEl.textContent = sess.title;
      inp.replaceWith(titleEl);
      sess.t.term.focus();
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
    inp.onblur = () => finish(true);
    inp.onclick = e => e.stopPropagation();
  }

  // run text in the active session (open one if none)
  async function runInTerminal(cmd) {
    pickPanel('term');
    const sess = active || newSession();
    if (!sess) return;
    await sess.t.run(cmd);
    sess.t.term.focus();
  }
  const openInTerminal = dir => runInTerminal(`cd ${shq(dir)}\r`);
  // 'Run script on connect': run it in a terminal; 'run once' clears it from the server afterwards.
  async function runOnConnect() {
    const cur = servers.find(x => x.id === s.id), oc = cur?.onConnect;
    if (!oc?.scriptId) return;
    const [list, globals] = await Promise.all([api.scripts.list(), api.scripts.globals()]).catch(() => [[], {}]);
    const x = list.find(y => y.id === oc.scriptId);
    if (!x) return toast(`${s.name}: the script to run on connect no longer exists`, true);
    const { text, missing } = fillVars(x.command, x.vars || {}, globals, envVarsFor(s.id), envByKey());
    await runInTerminal(scriptKeys(text, x));
    toast(`${s.name}: ran ${x.name}${missing.length ? ` (not defined: ${missing.map(k => `{{${k}}}`).join(' ')})` : ''}`, !!missing.length);
    if (oc.once) { await api.servers.save({ ...cur, onConnect: null }).catch(e => toast(cleanErr(e), true)); refreshServers(); }
  }

  q('.tnew').onclick = () => newSession();
  q('.tdownload').onclick = () => {
    if (!active) return;
    const a = el('a', { download: `${s.name}-${active.title}-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.txt`.replace(/[\\/]/g, '_'),
      href: URL.createObjectURL(new Blob([termText(active.t.term, Infinity) + '\n'], { type: 'text/plain' })) });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  // Drag terminal session tabs to reorder; the list follows the new order.
  dragReorder(q('.ttablist'), '.ttab', () => {
    const order = [...q('.ttablist').children];
    sessions.sort((a, b) => order.indexOf(a.tabEl) - order.indexOf(b.tabEl));
  });

  // ---- scripts side panel ----
  const scBox = $('#scriptsTpl').content.firstElementChild.cloneNode(true);
  scBox.hidden = true;
  q('.panel.term').append(scBox);
  const scPanel = makeScriptsPanel(scBox, { run: keys => runInTerminal(keys(s.id)), targets: () => [servers.find(x => x.id === s.id) || s] });
  q('.tscripts').onclick = () => {
    scBox.hidden = !scBox.hidden;
    q('.tscripts').classList.toggle('on', !scBox.hidden);
    if (!scBox.hidden) scPanel.load();
  };
  scBox.querySelector('.sc-close').onclick = () => { scBox.hidden = true; q('.tscripts').classList.remove('on'); };

  // ---- side terminal (inside file manager) ----
  let sideTerm = null;
  function openSide(dir) {
    sideTerm?.dispose();
    q('.sidepane').hidden = false;
    q('.sidetitle').textContent = dir;
    sideTerm = makeTerm(q('.sidepane .xhost'), v.connId, dir, s.id);
    requestAnimationFrame(() => sideTerm.term.focus());
  }
  q('.sideclose').onclick = () => { sideTerm?.dispose(); sideTerm = null; q('.sidepane').hidden = true; };

  // ---- file manager ----
  const fm = { path: '', entries: [], loaded: false, sort: { key: 'name', asc: true } };
  const dirCache = new Map(); // ponytail: unbounded per tab; LRU-cap it if memory ever matters
  let loadSeq = 0;
  const showDir = r => { Object.assign(fm, r, { loaded: true }); q('.path').value = r.path; renderFiles(); };
  // Revisited folders render instantly from cache, then refresh; only the latest request may render.
  async function loadDir(dir) {
    const seq = ++loadSeq;
    const hit = dir && dirCache.get(dir);
    if (hit) showDir(hit);
    try {
      const r = await api.sftp.list(v.connId, dir);
      dirCache.set(r.path, r);
      if (seq === loadSeq) showDir(r);
    } catch (e) {
      if (dir) dirCache.delete(dir);
      if (seq !== loadSeq) return;
      toast(`Cannot open ${dir || 'home'}: ${cleanErr(e)}`, true);
      q('.path').value = fm.path;
    }
  }

  function renderFiles() {
    const term = q('.fsearch').value.toLowerCase();
    const hidden = q('.showhidden').checked;
    const list = fm.entries
      .filter(e => (hidden || !e.name.startsWith('.')) && (!term || e.name.toLowerCase().includes(term)))
      .sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || fileCmp(a, b)); // folders stay on top
    for (const th of q('.fm thead').querySelectorAll('th.sortable')) {
      const on = th.dataset.sort === fm.sort.key;
      th.classList.toggle('on', on);
      th.querySelector('.sorti').textContent = on ? (fm.sort.asc ? '▲' : '▼') : '⇅';
    }
    q('.fm').classList.toggle('one', fmSingleClick());
    q('.frows').replaceChildren(...list.map(e => {
      const isDir = e.type === 'dir';
      const cwd = isDir ? e.path : fm.path;
      const tr = el('tr', { className: isDir ? 'dir' : '' },
        el('td', { className: 'fname' },
          fileIcon(fileKind(e)),
          el('span', { textContent: e.name }),
          e.link ? el('small', { className: 'link mono', textContent: `→ ${e.link}` }) : null),
        el('td', { className: 'r muted mono', textContent: isDir ? '—' : fmtSize(e.size) }),
        el('td', { className: 'r muted mono', textContent: ago(e.mtime) }),
        el('td', { className: 'r actions' },
          iconBtn('◧', 'Open in side terminal', () => openSide(cwd)),
          iconBtn('›_', 'Open in terminal', () => openInTerminal(cwd)),
          iconBtn('⧉', 'Copy path', () => navigator.clipboard.writeText(e.path).then(() => toast(`Copied ${e.path}`), err => toast(cleanErr(err), true))),
          isDir ? el('span', { className: 'ph-btn' }) : v.inLogs(e.path)
            ? iconBtn('≡✓', 'In Logs — click to open it in the Logs tab', () => v.openInLogs(e.path), 'icon inlogs')
            : iconBtn('≡⁺', 'Add to Logs', () => v.addToLogs(e.path)),
          iconBtn('⤓', isDir ? 'Download as .tar.gz' : 'Download', () => download(e)),
          iconBtn('🗑', 'Delete', () => remove(e), 'icon danger')));
      const act = () => (isDir ? loadDir(e.path) : download(e));
      if (fmSingleClick()) tr.onclick = ev => { if (!ev.target.closest('.actions') && !String(getSelection())) act(); };
      else tr.ondblclick = act;
      tr.oncontextmenu = ev => { ev.preventDefault(); ev.stopPropagation(); fileMenu(e); };
      return tr;
    }));
    const dirs = list.filter(e => e.type === 'dir').length;
    const bytes = list.reduce((n, e) => n + (e.type === 'dir' ? 0 : e.size || 0), 0);
    q('.fstat').textContent = `${dirs} folders · ${list.length - dirs} files · ${fmtSize(bytes)}`;
  }

  // Folders first (always), then the clicked column; click again to reverse.
  const fileCmp = (a, b) => {
    const k = fm.sort.key;
    const d = k === 'size' ? (a.size || 0) - (b.size || 0) : k === 'mtime' ? a.mtime - b.mtime : 0;
    return (fm.sort.asc ? 1 : -1) * (d || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  };
  for (const th of q('.fm thead').querySelectorAll('th.sortable')) {
    th.onclick = () => {
      const k = th.dataset.sort;
      fm.sort = { key: k, asc: fm.sort.key === k ? !fm.sort.asc : k === 'name' }; // size/date: biggest/newest first
      renderFiles();
    };
  }

  // ---- transfers: a card per upload/download with %, speed and time left; Cancel while running, Resume after a stop ----
  const fmtDur = sec => (sec < 60 ? `${Math.max(1, Math.round(sec))}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${String(Math.round(sec % 60)).padStart(2, '0')}s` : `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m`);
  // run(id, resume, info): performs the transfer (info.target = file saved so far); resolves with the API result.
  // Single files resume from the bytes already there; folders restart (labelled Retry).
  function transfer(kind, { resumable, run }) { // kind: 'up' | 'down'
    let card = null, t0 = 0, last = { t: 0, done: 0 }, speed = 0, cur = { done: 0, total: 0 }, id = '';
    const info = { target: '' };
    const make = name => {
      const fill = el('i'), pct = el('b', { className: 'xpct' }), meta = el('small', { className: 'xmeta mono' });
      const cancel = el('button', { type: 'button', className: 'xcancel', title: 'Cancel this transfer (a partial file can be resumed)', 'aria-label': 'Cancel transfer', onclick: () => api.sftp.cancel(id) });
      cancel.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'; // static markup
      const resume = el('button', { type: 'button', className: 'sm primary xresume', textContent: resumable ? 'Resume' : 'Retry', hidden: true,
        title: resumable ? 'Continue from where it stopped' : 'Folders start again from the beginning', onclick: () => go(true) });
      card = el('div', { className: `xfer ${kind} running` },
        el('span', { className: 'xicon' }, el('span', { textContent: kind === 'up' ? '⤒' : '⤓' })),
        el('div', { className: 'xmain' },
          el('div', { className: 'xline' }, el('b', { className: 'xname', textContent: name, title: name }), el('span', { className: 'grow' }), pct),
          el('div', { className: 'xbar' }, fill), meta),
        cancel, resume,
        iconBtn('×', 'Dismiss', () => card.remove(), 'icon xclose'));
      Object.assign(card, { fill, pct, meta, resume });
      q('.xfers').append(card);
    };
    const onProgress = p => {
      if (!card) make(p.name);
      const now = performance.now(), dt = (now - last.t) / 1000;
      if (p.target) info.target = p.target;
      if (dt > 0.2) { // smoothed speed, so the estimate doesn't jump around
        const inst = (p.done - last.done) / dt;
        speed = speed ? speed * 0.7 + Math.max(0, inst) * 0.3 : Math.max(0, inst);
        last = { t: now, done: p.done };
      }
      cur = p;
      const known = p.total > 0;
      card.classList.toggle('unknown', !known);
      const frac = known ? Math.min(0.99, p.done / p.total) : 0; // 100% only when it really finished
      card.fill.style.width = known ? `${frac * 100}%` : '';
      card.pct.textContent = known ? `${Math.floor(frac * 100)}%` : '';
      const left = known && speed > 0 ? ` · ${fmtDur((p.total - p.done) / speed)} left` : '';
      card.meta.textContent = `${fmtSize(p.done)}${known ? ` of ${fmtSize(p.total)}` : ''}${speed > 0 ? ` · ${fmtSize(speed)}/s` : ''}${left}`;
    };
    function finish(err) {
      xferHandlers.delete(id);
      if (!card) return; // cancelled before it started (file dialog)
      const secs = (performance.now() - t0) / 1000;
      card.classList.remove('running', 'unknown');
      card.classList.toggle('failed', !!err);
      card.classList.toggle('done', !err);
      card.querySelector('.xicon span').textContent = err ? '✕' : '✓';
      if (err) {
        const stopped = /Cancelled/.test(cleanErr(err));
        card.meta.textContent = (stopped ? 'Cancelled' : cleanErr(err)) + (cur.done ? ` · ${fmtSize(cur.done)} sent so far` : '');
        card.resume.hidden = false;
        return;
      }
      card.resume.hidden = true;
      card.fill.style.width = '100%';
      card.pct.textContent = '100%';
      card.meta.textContent = `Done · ${fmtSize(cur.done)} in ${fmtDur(secs)}` + (secs > 1 && cur.done ? ` · avg ${fmtSize(cur.done / secs)}/s` : '');
      setTimeout(() => { card.classList.add('gone'); setTimeout(() => card.remove(), 400); }, 6000);
    }
    async function go(resume) {
      id = Math.random().toString(36).slice(2);
      t0 = last.t = performance.now(); last.done = 0; speed = 0;
      if (card) { card.classList.remove('failed', 'done'); card.classList.add('running'); card.resume.hidden = true; card.querySelector('.xicon span').textContent = kind === 'up' ? '⤒' : '⤓'; }
      xferHandlers.set(id, onProgress);
      try { const r = await run(id, resume, info); finish(); return r; }
      catch (err) { finish(err); if (!/Cancelled/.test(cleanErr(err))) toast(`${kind === 'up' ? 'Upload' : 'Download'} failed: ${cleanErr(err)}`, true); }
    }
    return go;
  }

  async function download(e) {
    const isDir = e.type === 'dir';
    const saved = await transfer('down', { resumable: !isDir, run: (id, resume, info) =>
      api.sftp.download(v.connId, e.path, isDir, id, resume ? info.target : undefined) })(false);
    if (saved) toast(`Saved to ${saved}`, false, [
      { label: 'Open file', fn: () => api.sftp.openLocal(saved) },
      { label: 'Open containing folder', fn: () => api.sftp.revealLocal(saved) }]);
  }

  async function remove(e) {
    if (!confirm(`Delete ${e.path}${e.type === 'dir' ? ' and everything inside it' : ''}? This cannot be undone.`)) return;
    try { await api.sftp.delete(v.connId, e.path); toast(`Deleted ${e.name}`); } catch (err) { toast(`Delete failed: ${cleanErr(err)}`, true); }
    loadDir(fm.path);
  }

  // ---- right-click menu ----
  const copyText = t => navigator.clipboard.writeText(t).then(() => toast(`Copied ${t}`), err => toast(cleanErr(err), true));
  const joinPath = (dir, name) => `${dir.replace(/\/$/, '')}/${name}`;
  async function popup(items) { // native menu; an item's fn runs when it is picked
    const picked = await api.menu(items.map((i, n) => (i.sep ? i : { id: String(n), label: i.label, enabled: i.enabled })));
    if (picked != null) items[picked].fn();
  }
  async function fileMenu(e) {
    const isDir = e.type === 'dir', cwd = isDir ? e.path : fm.path, logged = !isDir && v.inLogs(e.path);
    await popup([
      isDir ? { label: 'Open', fn: () => loadDir(e.path) } : { label: 'View', fn: () => viewFile(e) },
      { label: isDir ? 'Download as .tar.gz' : 'Download', fn: () => download(e) },
      { sep: true },
      { label: 'Copy', fn: () => { fm.clip = e; toast(`Copied ${e.name}. Right-click a folder to paste it.`); } },
      { label: isDir ? 'Paste into folder' : 'Paste', enabled: !!fm.clip, fn: () => paste(cwd) },
      { label: 'Copy name', fn: () => copyText(e.name) },
      { label: 'Copy path', fn: () => copyText(e.path) },
      { sep: true },
      { label: 'Rename…', fn: () => rename(e) },
      ...(s.os === 'windows' ? [] : [{ label: 'Permissions…', fn: () => chmod(e) }]),
      ...(isDir ? [] : [{ label: logged ? 'Open in Logs' : 'Add to Logs', fn: () => (logged ? v.openInLogs : v.addToLogs)(e.path) }]),
      { sep: true },
      { label: 'Open in side terminal', fn: () => openSide(cwd) },
      { label: 'Open in terminal', fn: () => openInTerminal(cwd) },
      { sep: true },
      { label: 'Delete…', fn: () => remove(e) },
    ]);
  }
  q('.droparea').oncontextmenu = ev => { // empty space: actions on the folder itself
    ev.preventDefault();
    if (!fm.loaded) return;
    popup([
      { label: 'Paste', enabled: !!fm.clip, fn: () => paste(fm.path) },
      { sep: true },
      { label: 'New folder…', fn: () => q('.mkdir').click() },
      { label: 'Upload…', fn: () => upload() },
      { sep: true },
      { label: 'Copy folder path', fn: () => copyText(fm.path) },
      { label: 'Open in side terminal', fn: () => openSide(fm.path) },
      { label: 'Refresh', fn: () => loadDir(fm.path) },
    ]);
  };
  async function paste(dir) {
    const src = fm.clip;
    toast(`Copying ${src.name}…`);
    try { toast(`Pasted ${await api.sftp.copy(v.connId, src.path, dir)} into ${dir}`); }
    catch (err) { toast(`Paste failed: ${cleanErr(err)}`, true); }
    loadDir(fm.path);
  }
  async function rename(e) {
    const name = await askName(`Rename ${e.name}`, e.name);
    if (!name || name === e.name) return;
    if (/^\.\.?$|\//.test(name) || (s.os === 'windows' && name.includes('\\'))) return toast('A name cannot contain a path', true);
    try { await api.sftp.rename(v.connId, e.path, joinPath(dirname(e.path), name)); } catch (err) { toast(`Rename failed: ${cleanErr(err)}`, true); }
    loadDir(fm.path);
  }
  async function chmod(e) {
    const picker = permPicker(((e.mode ?? 0o644) & 0o777).toString(8).padStart(3, '0'));
    if (!await ask({ title: `Permissions of ${e.name}`, ok: 'Apply', body: [picker,
      ...(e.type === 'dir' ? [el('p', { className: 'hint', textContent: 'Changes the folder only, not what is inside it.' })] : [])] })) return;
    // setuid / setgid / sticky bits are kept
    const mode = (((e.mode ?? 0) & 0o7000) | parseInt(picker.value(), 8)).toString(8).padStart(3, '0');
    try { await api.sftp.chmod(v.connId, e.path, mode); toast(`Permissions of ${e.name}: ${mode}`); } catch (err) { toast(cleanErr(err), true); }
    loadDir(fm.path);
  }

  // ---- text viewer ----
  async function viewFile(e) {
    let r;
    try { r = await api.sftp.read(v.connId, e.path); } catch (err) { return toast(`Cannot view ${e.name}: ${cleanErr(err)}`, true); }
    const lines = r.text.split(/\r?\n/);
    if (lines.length > 1 && !lines.at(-1)) lines.pop();
    const body = el('div', { className: 'vbody mono', tabIndex: 0 }, ...lines.map(l => el('div', { textContent: l })));
    let hits = [], cur = -1;
    const count = el('small', { className: 'muted mono' });
    const go = step => {
      if (!hits.length) return;
      hits[cur]?.classList.remove('cur');
      cur = (cur + step + hits.length) % hits.length;
      hits[cur].classList.add('cur');
      hits[cur].scrollIntoView({ block: 'center' });
      count.textContent = `${cur + 1}/${hits.length}`;
    };
    const search = el('input', { className: 'search', placeholder: 'Search… (Enter: next, Shift+Enter: previous)', spellcheck: false,
      oninput: () => {
        const term = search.value.toLowerCase();
        hits.forEach(d => d.classList.remove('hit', 'cur'));
        hits = term ? [...body.children].filter(d => d.textContent.toLowerCase().includes(term)) : [];
        hits.forEach(d => d.classList.add('hit'));
        cur = -1;
        count.textContent = term && !hits.length ? 'No matches' : '';
        go(1);
      },
      onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); go(ev.shiftKey ? -1 : 1); } } });
    const wrap = el('button', { textContent: 'Wrap', onclick: () => wrap.classList.toggle('on', body.classList.toggle('wrap')) });
    const dlg = el('dialog', { id: 'viewDlg' },
      el('header', {}, el('b', { className: 'mono', textContent: e.path, title: e.path }),
        el('small', { className: 'muted', textContent: r.truncated ? `${fmtSize(r.size)} · showing the end of the file only` : fmtSize(r.size) }),
        iconBtn('×', 'Close', () => dlg.close())),
      el('div', { className: 'toolbar' }, search, count, el('span', { className: 'grow' }), wrap,
        el('button', { textContent: 'Copy', onclick: () => navigator.clipboard.writeText(r.text).then(() => toast('Copied the text'), err => toast(cleanErr(err), true)) }),
        el('button', { textContent: 'Download', onclick: () => { dlg.close(); download(e); } })),
      body);
    dlg.onclose = () => dlg.remove();
    document.body.append(dlg);
    dlg.showModal();
    search.focus();
  }

  async function upload(locals) {
    if (!locals?.length) locals = await api.deploy.pickFiles(); // chosen here (not in main) so Resume can reuse the same files
    if (!locals.length) return;
    const dir = fm.path; // a resume goes to the same folder even if you browse elsewhere meanwhile
    const perms = s.os === 'windows' ? null : await askUploadPerms(); // fixed here, so Resume uploads the same way
    if (perms === undefined) return;
    const r = await transfer('up', { resumable: true, run: (id, resume) => api.sftp.upload(v.connId, dir, locals, id, resume, perms) })(false);
    if (r) {
      const done = `Uploaded ${r.count} item${r.count === 1 ? '' : 's'} to ${dir}`, bad = r.permsFailed;
      if (bad.length) toast(`${done}, but the server refused to set permissions on: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? ` and ${bad.length - 3} more` : ''}`, true);
      else toast(done);
    }
    loadDir(fm.path);
  }

  q('.up').onclick = () => loadDir(dirname(fm.path));
  q('.homedir').onclick = () => loadDir('');
  q('.refresh').onclick = () => loadDir(fm.path);
  q('.path').onkeydown = e => { if (e.key === 'Enter') loadDir(q('.path').value.trim()); };
  q('.fsearch').oninput = renderFiles;
  q('.showhidden').onchange = renderFiles;
  q('.upload').onclick = () => upload();
  q('.sideterm').onclick = () => openSide(fm.path);
  q('.mkdir').onclick = async () => {
    const name = await askName('New folder name');
    if (!name) return;
    try { await api.sftp.mkdir(v.connId, `${fm.path.replace(/\/$/, '')}/${name}`); } catch (err) { toast(cleanErr(err), true); }
    loadDir(fm.path);
  };

  const drop = q('.droparea');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = e => { if (!drop.contains(e.relatedTarget)) drop.classList.remove('over'); };
  drop.ondrop = e => {
    e.preventDefault();
    drop.classList.remove('over');
    const paths = [...e.dataTransfer.files].map(f => api.pathForFile(f)).filter(Boolean);
    if (paths.length) upload(paths);
  };

  // ---- logs ----
  const lg = { paths: [...(s.logPaths || [])], cur: null, live: false, tailId: null, loading: false, less: false, dir: 1, m: null };
  lg.app = new Map(); // ponytail: app logs by key "app:<appId>:<logId>" -> {name, path, mode, tailId, appName}
  const curFile = () => lg.app.get(lg.cur)?.path || lg.cur; // the file of the selected source (app logs are keyed)
  const lbody = q('.lbody');
  const store = new LogStore(); // the lines (logview.js); only the rows on screen are ever in the DOM
  const view = new LogView(lbody, store, () => updateLessBar());

  view.onWrapOff = () => { paintWrap(false); toast('This log is too long to wrap. Load fewer lines or use a filter.', true); };
  const paintWrap = on => { q('.lwrap').classList.toggle('on', on); q('.lwrap').setAttribute('aria-pressed', on); };
  const setWrap = on => { paintWrap(on); view.setWrap(on); };
  q('.lwrap').onclick = () => { const on = !view.wrap; setWrap(on); try { localStorage.setItem('logWrap', on ? 'on' : 'off'); } catch { /* not remembered */ } };
  try { setWrap(localStorage.getItem('logWrap') === 'on'); } catch { /* off */ }

  function renderSources() {
    const f = q('.lfilter').value.toLowerCase();
    q('.lcount').textContent = lg.paths.length + lg.app.size;
    q('.llist').replaceChildren(...[...lg.app].filter(([k, a]) => !f || a.name.toLowerCase().includes(f)).map(([k, a]) =>
      el('li', { className: k === lg.cur ? 'active' : '', title: `Application: ${a.appName}\n${a.path}`, onclick: () => selectLog(k) },
        el('span', { textContent: `${{ tail: '● ', record: '⏺ ' }[a.mode] || ''}${a.name}` }))), ...lg.paths.filter(p => !f || p.toLowerCase().includes(f)).map(p =>
      el('li', { className: p === lg.cur ? 'active' : '', title: p, onclick: () => selectLog(p) },
        el('span', { textContent: (isEventLogSrc(p) ? '⚑ ' : '▫ ') + srcName(p) }),
        iconBtn('×', 'Remove source', () => removeSource(p)))));
  }
  const saveSources = () => api.servers.setLogPaths(s.id, lg.paths);
  function removeSource(p) {
    lg.paths = lg.paths.filter(x => x !== p);
    saveSources();
    if (fm.loaded) renderFiles(); // its "Add to Logs" button turns back
    if (lg.cur === p) {
      stopTail(); lg.cur = null; store.reset(); view.reset(); updateLogStat();
      q('.lname').textContent = 'Select a log source'; q('.lpath').textContent = ''; q('.lcopy').hidden = true;
    }
    renderSources();
  }
  function addLogSource(p) {
    p = String(p).trim();
    if (!p) return null;
    if (!lg.paths.includes(p)) { lg.paths.push(p); saveSources(); }
    return p;
  }
  q('.ladd').onsubmit = e => {
    e.preventDefault();
    const inp = q('.ladd input');
    const p = addLogSource(inp.value);
    if (!p) return;
    inp.value = '';
    selectLog(p);
  };
  q('.lfilter').oninput = renderSources;
  // From the File Manager: add the file as a log source (stays on the File Manager; the button turns green).
  v.inLogs = p => lg.paths.includes(p);
  v.addToLogs = p => {
    addLogSource(p);
    renderFiles();
    toast(`Added to Logs: ${p}`);
  };
  v.openInLogs = p => { pickPanel('logs'); selectLog(p); };

  // Suggestions for the "add source" box, by the server's OS (known after the first connection).
  const LOG_SUGGEST = {
    windows: ['eventlog:System', 'eventlog:Application', 'eventlog:Security', 'eventlog:Setup',
      'eventlog:Microsoft-Windows-OpenSSH/Operational', 'eventlog:Microsoft-Windows-PowerShell/Operational',
      'C:\\ProgramData\\ssh\\logs\\sshd.log', 'C:\\Windows\\Logs\\CBS\\CBS.log', 'C:\\Windows\\Logs\\DISM\\dism.log'],
    macos: ['/var/log/system.log', '/var/log/install.log', '/var/log/wifi.log'],
    linux: ['/var/log/syslog', '/var/log/messages', '/var/log/auth.log', '/var/log/secure', '/var/log/kern.log',
      '/var/log/cloud-init.log', '/var/log/nginx/error.log', '/var/log/nginx/access.log', '/var/log/dpkg.log', '/var/log/dnf.log'],
  };
  // OS detected on the live connection wins; before that, what we last knew (RDP entries are Windows).
  const osOf = async () => (v.connId && (await api.ssh.os(v.connId).catch(() => '')))
    || servers.find(x => x.id === s.id)?.os || s.os || (typeOf(s) === 'rdp' ? 'windows' : '');
  const suggId = 'lsugg-' + s.id;
  const sugg = el('datalist', { id: suggId });
  root.append(sugg);
  q('.ladd input').setAttribute('list', suggId);
  const fillSuggest = async () => {
    const os = await osOf();
    q('.ladd input').placeholder = os === 'windows' ? 'C:\\path\\app.log  or  eventlog:System' : '/var/log/syslog';
    sugg.replaceChildren(...(LOG_SUGGEST[os] || LOG_SUGGEST.linux).filter(x => !lg.paths.includes(x)).map(value => el('option', { value })));
  };
  q('.ladd input').onfocus = fillSuggest;
  fillSuggest();

  // Replaces the app logs (on connect, and again after Applications are saved). The open app log follows:
  // gone -> cleared; its background tail restarted (path / mode changed) -> re-attached; otherwise untouched.
  v.addAppLogs = list => {
    const was = lg.app.get(lg.cur);
    lg.app.clear();
    for (const a of list || []) lg.app.set(`app:${a.appId}:${a.logId}`, a);
    const now = lg.app.get(lg.cur);
    if (was && !now) { stopTail(); lg.cur = null; store.reset(); view.reset(); q('.lname').textContent = ''; q('.lpath').textContent = ''; updateLogStat(); }
    else if (was && now && (now.tailId !== was.tailId || now.path !== was.path)) selectLog(lg.cur);
    renderSources();
    v.paintApps?.();
  };

  // ---- Applications module (feature 'apps'): a card per app bound to this server, then its notifications ----
  q('.navitem[data-panel="sapps"]').hidden = !featureOn('apps') || !!s.local;
  const checking = new Set(); // app ids being checked from this page, shown on their cards
  async function checkApps(appIds) {
    for (const id of appIds) checking.add(id);
    v.paintApps();
    for (const id of appIds) {
      try {
        for (const r of await api.apps.check(id, s.id)) {
          const cur = servers.find(x => x.id === s.id) || s; // the list is re-read while a check runs
          if (r.info) (cur.appInfo ||= {})[id] = r.info; else if (r.error) toast(`${s.name}: ${r.error}`, true);
        }
      } catch (e) { toast(cleanErr(e), true); }
      checking.delete(id);
      v.paintApps();
    }
  }
  // Adds this server to an application's servers, then checks it here and shows the result.
  async function assignApp(doc, mine) {
    if (!doc.apps.length) return toast('No applications yet. Add one in Applications.');
    const all = [...doc.apps].sort((x, y) => x.name.localeCompare(y.name));
    const pick = el('select', { size: Math.min(Math.max(all.length, 3), 8) }, ...all.map(a => el('option', { value: a.id, disabled: mine.includes(a), textContent: a.name + (mine.includes(a) ? ' (already on this server)' : '') })));
    pick.value = all.find(a => !mine.includes(a))?.id || '';
    if (!(await ask({ title: `Assign ${s.name} to an application`, ok: 'Assign', okDisabled: !pick.value, body: [pick, 'Only this server is added and checked.'] })) || !pick.value) return;
    const id = pick.value;
    try {
      await api.apps.save({ ...doc, types: doc.types.map(t => (t.id === id ? { ...t, serverIds: [...new Set([...(t.serverIds || []), s.id])] } : t)) });
    } catch (e) { return toast(cleanErr(e), true); }
    toast(`${s.name} assigned to ${all.find(a => a.id === id).name}. Checking it…`);
    await checkApps([id]); // main joins it with the check the save queued, if that one is already running
  }
  // Removes this server from an application (main then drops its status here). One the app's rules pick can't be removed this way: it would just come back.
  async function unassignApp(doc, a) {
    if ((a.matched || []).includes(s.id)) return toast(`${a.name} picks ${s.name} by its rules: change them in Applications.`, true);
    if (!(await ask({ title: `Unassign ${s.name} from ${a.name}`, ok: 'Unassign', danger: true, body: ['Only this server is removed. Its status for this application is cleared.'] }))) return;
    try {
      await api.apps.save({ ...doc, types: doc.types.map(t => (t.id === a.id ? { ...t, serverIds: (t.serverIds || []).filter(id => id !== s.id) } : t)) });
    } catch (e) { return toast(cleanErr(e), true); }
    toast(`${s.name} unassigned from ${a.name}.`);
    await refreshServers(); // the stored status is gone
    v.paintApps();
  }
  // Registry section of a card: a sub section per folder (click its name to copy), its values with an info button each.
  const regInfo = new Set(); // open info notes, kept across repaints
  let cardSize = null; // the size picked on this page; until then: large for a single application, else the remembered one
  function regSection(appId, list) {
    if (!list?.length) return null;
    return el('div', { className: 'sareg' }, el('h6', { textContent: 'Registry' }), ...list.map(g => el('div', { className: 'saregf' },
      el('button', { className: 'linkbtn saregn', textContent: `📁 ${g.name}`, title: `Copy the folder path\n${g.key}`, onclick: () => copyText(g.alias ? `${g.alias}: ${g.key}` : g.key) }),
      g.found ? null : el('span', { className: 'saproc bad', textContent: 'key not found' }),
      el('div', { className: 'saprocs' },
        ...g.rows.map((x, n) => {
          const id = `${appId}/${g.key}/${n}`, note = el('div', { className: 'saregi mono', hidden: !regInfo.has(id) },
            el('div', { textContent: `Path: ${g.key}` }), el('div', { textContent: `Name: ${x.name}` }), el('div', { textContent: `Value: ${x.value ?? '(missing)'}` }));
          return el('div', { className: 'saregv' },
            el('span', { className: 'saproc ' + (!x.ok ? 'bad' : x.op ? 'ok' : '') }, el('b', { textContent: x.alias || x.name }), ` = ${x.value ?? '—'}`),
            iconBtn('i', 'Full path and value', () => { note.hidden = !note.hidden; regInfo[note.hidden ? 'delete' : 'add'](id); }, 'dinfo'), note);
        }),
        ...g.subkeys.map(k => el('span', { className: 'saproc', textContent: `📁 ${k}` }))))));
  }
  v.paintApps = async () => {
    if (!featureOn('apps') || s.local || q('.panel.sapps').hidden) return; // painted when shown
    const doc = await api.apps.list().catch(() => null) || { apps: [], types: [] };
    const cur = servers.find(x => x.id === s.id) || s;
    const ids = a => [...(a.serverIds || []), ...(a.matched || [])]; // + rule matches
    const mine = doc.apps.filter(a => ids(a).includes(s.id)).sort((x, y) => x.name.localeCompare(y.name));
    const names = Object.fromEntries(doc.apps.map(a => [a.id, a.name]));
    q('.sacount').textContent = mine.length ? `${mine.length} on this server` : '';
    q('.sacheck').hidden = !mine.length;
    q('.sacheck').onclick = () => checkApps(mine.map(a => a.id));
    q('.saassign').onclick = () => assignApp(doc, mine);
    // Card size: compact grid or large cards with more details; remembered for every server (localStorage saSize).
    const single = mine.length === 1;
    const big = (cardSize || (single ? 'large' : (() => { try { return localStorage.getItem('saSize'); } catch { return null; } })())) === 'large';
    q('.sacards').classList.toggle('big', big);
    q('.sacards').classList.toggle('one', single); // a single large card takes the whole width
    for (const b of q('.sasize').children) {
      b.classList.toggle('on', (b.dataset.sz === 'large') === big);
      b.onclick = () => { cardSize = b.dataset.sz; try { localStorage.setItem('saSize', b.dataset.sz); } catch { /* not remembered */ } v.paintApps(); };
    }
    // Card: status header, metric tiles (colored by health), details, log chips.
    const tile = (k, val, tone = '') => el('div', { className: 'satile ' + tone }, el('span', { textContent: k }), el('b', { textContent: val ?? '—' }));
    const row = (k, val) => (val ? el('div', { className: 'sadet' }, el('span', { textContent: k }), el('span', { className: 'mono', textContent: String(val), title: String(val) })) : null);
    q('.sacards').replaceChildren(...(mine.length ? mine.map(a => {
      const i = cur.appInfo?.[a.id] || {}, logs = [...lg.app.values()].filter(l => l.appId === a.id), type = doc.types.find(t => t.id === a.typeId);
      const c = { ...(type || {}), ...(a.overrides || {}) }, svcs = Object.entries(i.services || {});
      const has = { appName: hasSource(c.appName), version: hasSource(c.version), osName: !!c.osName?.some(r => String(r.value).trim()),
        port: !!c.port, http: !!c.http?.url, processes: !!c.processes?.length, services: !!c.services?.length };
      const procs = Object.entries(i.processes || {}), lowProc = (type?.processes || []).some(p => i.processes?.[p.name] != null && i.processes[p.name] < (p.min ?? 1));
      const http = i.httpCode == null ? null : i.httpCode, httpOk = http != null && http === +(c.http?.expectCode || 200);
      const need = n => (c.processes || []).find(p => p.name === n)?.min ?? 1;
      const issues = !i.at ? [] : [i.port === false && `Port ${c.port || ''} closed`, ...procs.filter(([n, k]) => k < need(n)).map(([n, k]) => `${n}: ${k}/${need(n)} running`),
        ...svcs.filter(([, st]) => st !== 'running').map(([n, st]) => `Service ${n} ${st}`), http != null && !httpOk && `HTTP ${http}`,
        ...(i.registry || []).flatMap(g => g.rows.filter(x => !x.ok).map(x => `Registry ${g.name}: ${x.alias || x.name} ${x.value == null ? 'missing' : `= ${x.value}`}`))].filter(Boolean);
      const appNotes = big ? (cur.notifications || []).filter(n => n.appId === a.id).sort((x, y) => y.at - x.at).slice(0, 4) : [];
      return el('section', { className: 'sacard ' + (i.status || 'none') },
        el('header', {},
          el('span', { className: 'sadot' }),
          el('div', { className: 'satitle' }, el('b', { textContent: a.name }), el('small', { textContent: i.os ? APP_OS_NAME[i.os] || i.os : '' })),
          el('span', { className: 'apill ' + (i.status || 'none'), textContent: checking.has(a.id) ? 'checking…' : i.status || 'not checked' }),
          (b => (b.append(tiSvg('refresh')), b.setAttribute('aria-label', 'Check now'), b))(iconBtn('', 'Check now', () => checkApps([a.id]), 'icon saref')),
          (b => (b.append(tiSvg('unlink')), b.setAttribute('aria-label', 'Unassign this server'), b))(iconBtn('', 'Unassign this server', () => unassignApp(doc, a), 'icon saref'))),
        issues.length ? el('div', { className: 'saissues' }, ...issues.map(t => el('span', { textContent: t }))) : null,
        // Tiles only for what this application has configured (its type + this app's overrides).
        i.at ? el('div', { className: 'satiles' },
          has.appName ? tile('Name', i.appName || null) : null,
          has.version || has.osName ? tile('Version', i.version || (i.installed?.version) || null) : null,
          has.port ? tile('Port', i.port === true ? 'Open' : i.port === false ? 'Closed' : null, i.port === true ? 'ok' : i.port === false ? 'bad' : '') : null,
          has.http ? tile('HTTP', http, http == null ? '' : httpOk ? 'ok' : 'warn') : null,
          has.processes ? tile('Processes', procs.length ? procs.map(([, c]) => c).reduce((x, y) => x + y, 0) : null, procs.length ? (lowProc ? 'bad' : 'ok') : '') : null,
          has.services ? Object.assign(tile('Services', `${svcs.filter(([, st]) => st === 'running').length}/${svcs.length}`,
            !svcs.length ? '' : svcs.every(([, st]) => st === 'running') ? 'ok' : 'bad'), { title: svcs.length ? '' : 'None for this OS' }) : null) : null,
        i.at ? el('div', { className: 'sadets' },
          row('Path', i.path),
          row('Installed', i.installed === null ? 'not found' : i.installed && `${i.installed.name} ${i.installed.version} · ${i.installed.source}`),
          big ? row('Type', type?.name) : null,
          big && has.port ? row('Port', c.port) : null,
          big && has.http ? row('HTTP check', `${c.http.url} → expect ${c.http.expectCode || 200}`) : null,
          procs.length ? el('div', { className: 'sadet' }, el('span', { textContent: 'Processes' }), el('span', { className: 'saprocs' }, ...procs.map(([n, k]) => {
            const ok = k >= need(n);
            return el('span', { className: 'saproc ' + (ok ? 'ok' : 'bad'), title: ok ? `${k} running` : `${k} running — fewer than needed` }, el('b', { textContent: n }), big ? ` ${k}/${need(n)}` : ` (${k})`);
          }))) : null,
          svcs.length ? el('div', { className: 'sadet' }, el('span', { textContent: 'Services' }), el('span', { className: 'saprocs' }, ...svcs.map(([n, st]) =>
            el('span', { className: 'saproc ' + (st === 'running' ? 'ok' : 'bad'), title: st }, el('b', { textContent: n }), big ? ` ${st}` : '')))) : null) : null,
        regSection(a.id, i.registry),
        i.at ? null : el('p', { className: 'saempty', textContent: 'Not checked yet — press ⟳ to check it now.' }),
        appNotes.length ? el('div', { className: 'sarecent' }, el('span', { textContent: 'Recent events' }), ...appNotes.map(n => el('div', { className: 'sanote ' + n.level, title: n.body || '' },
          el('i'), el('b', { textContent: n.title }), el('small', { textContent: noteWhen(n.at) })))) : null,
        logs.length ? el('div', { className: 'salogs' }, ...logs.map(l => el('button', { className: 'salog ' + l.mode, title: l.path,
          onclick: () => { pickPanel('logs'); selectLog(`app:${l.appId}:${l.logId}`); } }, el('i', { textContent: { tail: '●', record: '⏺' }[l.mode] || '≡' }), l.name))) : null,
        el('footer', { title: i.at ? new Date(i.at).toLocaleString() : '' , textContent: !i.at ? '' : (agoShort(i.at) === 'now' ? 'Checked just now' : `Checked ${agoShort(i.at)} ago`) + (big ? ` · ${new Date(i.at).toLocaleString()}` : '') }));
    }) : [el('p', { className: 'muted', textContent: 'No application is bound to this server. Bind it in Applications → Application - Servers.' })]));
    const notes = noteRows(cur, names, 100, () => after()), unread = (cur.notifications || []).filter(n => !n.read).length;
    const after = async () => { await refreshServers(); paintSrvPanel(); v.paintMute?.(); v.paintApps(); };
    q('.sanotes').replaceChildren(el('div', { className: 'sahead' }, el('b', { textContent: 'Notifications' }), unread ? el('small', { className: 'sanew', textContent: `${unread} new` }) : null,
      el('span', { className: 'grow' }), ...(notes.length ? noteActions(cur, after) : [])),
    notes.length ? el('div', { className: 'nlist' }, ...notes) : el('p', { className: 'muted', textContent: 'No notifications.' }));
  };
  // ponytail: attach to the background tail of an app log; stopTail only detaches (see stopTail).
  function attachAppLog(a) {
    stopTail(); syncLessUi(); store.reset(); view.reset(); store.max = Number(q('.llines').value) || LOG_MAX_LINES; filterAll();
    const id = crypto.randomUUID();
    lg.tailId = id; lg.live = true; lg.loading = false;
    tailHandlers.set(id, { data: feed, end: () => { if (lg.tailId === id) { lg.tailId = null; lg.live = false; updateLogStat(); } } });
    updateLogStat();
    api.logs.attach(a.tailId, id).catch(err => toast(cleanErr(err), true));
  }
  function selectLog(p) {
    const a = lg.app.get(p);
    lg.cur = p;
    q('.lname').textContent = a ? a.name : srcName(p);
    q('.lname').title = a ? `Application: ${a.appName}` : '';
    q('.lpath').textContent = a ? a.path : isEventLogSrc(p) ? 'Windows Event Log' : p;
    q('.lcopy').hidden = !a && isEventLogSrc(p);
    q('.ldl').hidden = !a && isEventLogSrc(p); // an event log isn't a file
    renderSources();
    if (a?.tailId) return attachAppLog(a);
    stopTail();
    reloadLog();
  }

  function stopTail() {
    if (lg.tailId) { api.logs.stop(lg.tailId); tailHandlers.delete(lg.tailId); lg.tailId = null; } // app logs: stop = detach only
    lg.loading = false;
  }

  function updateLogStat() {
    for (const b of root.querySelectorAll('.lv')) b.querySelector('small').textContent = store.counts[b.dataset.lv] || '';
    q('.lstat').textContent = (lg.loading ? 'Loading… ' : '') + `${store.length.toLocaleString()} of ${store.text.length.toLocaleString()} lines`
      + (store.full ? ` · stopped at ${LOG_MAX_LINES.toLocaleString()} lines` : '');
    q('.llive').classList.toggle('on', lg.live);
    q('.llivetag').hidden = !lg.live;
    updateLessBar();
  }
  // Less mode's bottom line, like the one less prints: where you are in the file.
  function updateLessBar() {
    if (!lg.less) return;
    const n = store.length, b = view.bottom() + 1;
    q('.llpos').textContent = `${lg.cur ? basename(curFile()) : ''}  lines ${n ? view.top() + 1 : 0}-${b} of ${n.toLocaleString()} (${n ? Math.min(100, Math.round(b * 100 / n)) : 0}%)`
      + (lg.loading ? '  · loading…' : b >= n ? '  (END)' : '');
  }

  // The time window, level buttons and (in Filter mode) the search decide which lines are shown; the search also marks and counts matches.
  lg.levels = new Set(); // empty = all levels
  const sinceCutoff = () => { const ms = Number(q('.lsince').value); return ms ? Date.now() - ms : 0; };
  let logSearchTimer = 0; // non-zero while a typed search waits to be applied
  function showHits(r) { // r = the result of a jump: "3 / 120"
    const m = lg.m, n = view.hits.length, out = q('.lhits');
    out.classList.toggle('err', !!m?.error);
    out.textContent = m?.error ? m.error : !m ? '' : !n ? 'no match' : r ? `${r.n.toLocaleString()} / ${r.total.toLocaleString()}${r.wrapped ? ' (wrapped)' : ''}` : `${n.toLocaleString()} match${n === 1 ? '' : 'es'}`;
  }
  function filterAll() {
    clearTimeout(logSearchTimer); logSearchTimer = 0;
    lg.m = makeMatcher(q('.lsearch').value, { ignoreCase: q('.licase').checked, regex: q('.lregex').checked });
    const m = lg.m && !lg.m.error ? lg.m : null;
    store.setFilter({ cutoff: sinceCutoff(), levels: lg.levels, matcher: m, onlyMatches: q('.lmode').value === 'filter' });
    view.setMatcher(m);
    showHits();
    updateLogStat();
  }
  q('.lsearch').oninput = () => { clearTimeout(logSearchTimer); logSearchTimer = setTimeout(filterAll, 120); }; // big logs: not on every keystroke
  q('.lmode').onchange = filterAll;
  q('.lsince').onchange = filterAll;
  q('.licase').onchange = filterAll;
  q('.lregex').onchange = filterAll;
  for (const b of root.querySelectorAll('.lv')) {
    b.onclick = () => {
      lg.levels[lg.levels.has(b.dataset.lv) ? 'delete' : 'add'](b.dataset.lv);
      b.classList.toggle('on', lg.levels.has(b.dataset.lv));
      filterAll();
    };
  }
  const jump = dir => { if (logSearchTimer) filterAll(); showHits(view.goto(dir)); }; // Enter right after typing: apply the search first
  q('.lnext').onclick = () => jump(1);
  q('.lprev').onclick = () => jump(-1);
  q('.lsearch').onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); jump(e.shiftKey ? -lg.dir : lg.dir); if (lg.less) lbody.focus(); }
    else if (e.key === 'Escape') lbody.focus();
  };
  // Less mode keys (the viewer has focus): the ones from less that make sense here.
  lbody.onkeydown = e => {
    if (!lg.less || e.metaKey || e.altKey) return;
    const k = e.ctrlKey ? { f: ' ', b: 'b', d: 'd', u: 'u', n: 'j', p: 'k' }[e.key] : e.key;
    const keys = {
      j: () => view.scrollLines(1), ArrowDown: () => view.scrollLines(1), Enter: () => view.scrollLines(1), e: () => view.scrollLines(1),
      k: () => view.scrollLines(-1), ArrowUp: () => view.scrollLines(-1), y: () => view.scrollLines(-1),
      ' ': () => view.page(1), f: () => view.page(1), PageDown: () => view.page(1),
      b: () => view.page(-1), PageUp: () => view.page(-1),
      d: () => view.page(1, true), u: () => view.page(-1, true),
      g: () => view.toStart(), Home: () => view.toStart(), '<': () => view.toStart(),
      G: () => view.toEnd(), End: () => view.toEnd(), '>': () => view.toEnd(),
      '/': () => { lg.dir = 1; q('.lsearch').focus(); q('.lsearch').select(); },
      '?': () => { lg.dir = -1; q('.lsearch').focus(); q('.lsearch').select(); },
      '&': () => { q('.lmode').value = 'filter'; lg.dir = 1; q('.lsearch').focus(); q('.lsearch').select(); filterAll(); },
      n: () => jump(lg.dir), N: () => jump(-lg.dir),
    };
    if (!keys[k]) return;
    e.preventDefault();
    keys[k]();
  };
  q('.lcopy').onclick = () => lg.cur && copyText(curFile()); // app logs: their file, not the internal key

  // New text from the server (a load or the live tail): parse it into the store; the view follows the end (except in less mode).
  function feed(chunk) {
    const old = store.length;
    let r;
    view.update(() => { r = store.push(chunk, !lg.less); }, !lg.less);
    view.grew(old, r.dropped);
    if (store.full) { stopTail(); toast(`Stopped at ${LOG_MAX_LINES.toLocaleString()} lines — use a filter, or a smaller option, for the rest`); }
    updateLogStat();
    showHits();
  }
  function syncLessUi() {
    lg.less = q('.llines').value === 'less';
    if (lg.less) lg.live = false; // less reads the file, it does not follow it
    q('.lless').hidden = !lg.less;
    q('.llive').disabled = lg.less;
    q('.llive').title = lg.less ? 'Not available in less mode (pick a line count to follow the log)' : 'Start / stop tailing';
  }

  async function reloadLog() {
    stopTail();
    syncLessUi();
    store.reset(); view.reset();
    const mode = q('.llines').value;
    store.max = Number(mode) || LOG_MAX_LINES; // 500 / 2000 / 10000: keep the last N lines while following
    filterAll(); // the reset cleared the filters: apply the controls again
    if (!lg.cur || !v.connId) return;
    const n = lg.less ? 'all' : mode;
    const file = curFile();
    let id = null;
    try {
      if (lg.live) {
        id = await api.logs.tail(v.connId, file, n);
        if (!lg.live || curFile() !== file) return api.logs.stop(id); // user changed something meanwhile
        lg.tailId = id;
        tailHandlers.set(id, {
          data: feed,
          end: () => { if (lg.tailId === id) { lg.tailId = null; lg.live = false; updateLogStat(); } },
        });
      } else {
        // Streamed: lines appear as they arrive, so a huge file is usable straight away.
        id = crypto.randomUUID();
        lg.tailId = id; lg.loading = true;
        tailHandlers.set(id, {
          data: feed,
          end: () => {
            if (lg.tailId !== id) return;
            lg.tailId = null; lg.loading = false;
            const old = store.length; let r;
            view.update(() => { r = store.finish(); }, !lg.less);
            view.grew(old, r.dropped);
            updateLogStat();
          },
        });
        updateLogStat();
        await api.logs.load(v.connId, file, n, id);
      }
    } catch (err) {
      if (id && lg.tailId === id) { tailHandlers.delete(id); lg.tailId = null; lg.loading = false; updateLogStat(); }
      toast(`${basename(file)}: ${cleanErr(err)}`, true);
    }
    if (lg.less) lbody.focus();
  }

  q('.llive').onclick = () => {
    if (lg.less) return;
    lg.live = !lg.live;
    if (lg.live) reloadLog();
    else { stopTail(); updateLogStat(); } // stopping keeps what's on screen
  };
  q('.llines').onchange = () => {
    reloadLog();
    if (q('.llines').value === 'less') showLessHelp(() => lbody.focus());
  };
  q('.lrefresh').onclick = reloadLog;
  q('.lclear').onclick = () => { view.update(() => store.clear(), false); view.setMatcher(lg.m && !lg.m.error ? lg.m : null); showHits(); updateLogStat(); }; // screen only, tail keeps running
  // SFTP on Windows wants /C:/dir/file, people type C:\dir\file
  const sftpPath = p => (/^[A-Za-z]:[\\/]/.test(p) ? '/' + p.replace(/\\/g, '/') : p);
  q('.ldl').onclick = () => lg.cur && !isEventLogSrc(lg.cur) && download({ name: srcName(curFile()), path: sftpPath(curFile()), type: 'file' });

  // Ask AI about the log: sends the lines currently shown (filters applied), newest last.
  const AI_LINES = 3000; // the newest shown lines; the server side trims further to the model's limit
  const visibleLogText = () => store.viewLines(AI_LINES).join('\n');
  q('.laiBtn').onclick = () => {
    const box = q('.lai');
    box.hidden = !box.hidden;
    if (!box.hidden) {
      const n = Math.min(store.length, AI_LINES);
      q('.laiNote').textContent = lg.cur
        ? `Sends the ${store.length > AI_LINES ? 'newest ' : ''}${n} line${n === 1 ? '' : 's'} shown now (after filters) from ${curFile()}. Narrow with the filters first for a focused answer.`
        : 'Select a log source first.';
      q('.laiQ').focus();
    }
  };
  q('.laiClose').onclick = () => { q('.lai').hidden = true; };
  q('.laiForm').onsubmit = async e => {
    e.preventDefault();
    if (!v.connId || !lg.cur) return;
    const text = visibleLogText();
    if (!text.trim()) { q('.laiNote').textContent = 'No lines shown — load the log or relax the filters.'; return; }
    const btn = q('.laiForm button.primary');
    btn.disabled = true; btn.textContent = 'Analyzing…';
    try {
      const answer = await api.ai.analyze(v.connId, { kind: 'logs', question: q('.laiQ').value.trim(), text, source: curFile() });
      showAiAnswer(q('.lai .aiOut'), answer);
    } catch (err) {
      showAiError(q('.laiNote'), err);
    } finally {
      btn.disabled = false; btn.textContent = 'Analyze';
    }
  };
  renderSources();

  // ---- AI (suggest, show, run only on approval) ----
  q('.aiForm').onsubmit = async e => {
    e.preventDefault();
    const req = q('.aiInput').value.trim();
    if (!req || !v.connId) return;
    q('.aiError').textContent = '';
    q('.aiResult').hidden = true;
    q('.tAiOut').hidden = true;
    const btn = q('.aiSuggest');
    btn.disabled = true; btn.textContent = 'Thinking…';
    try {
      const r = await api.ai.suggest(v.connId, req);
      q('.aiCmd').value = r.command;
      q('.aiExplain').textContent = r.explanation;
      q('.aiRisk').textContent = `risk: ${r.risk}`;
      q('.aiRisk').className = 'aiRisk risk-' + r.risk;
      q('.aiResult').hidden = false;
    } catch (err) {
      showAiError(q('.aiError'), err);
    } finally {
      btn.disabled = false; btn.textContent = 'Suggest command';
    }
  };

  // Ask about the terminal screen: sends the active session's recent output (read-only, nothing runs).
  q('.aiAsk').onclick = async () => {
    if (!v.connId) return;
    const sess = active;
    if (!sess) { q('.aiError').textContent = 'Open a terminal session first.'; return; }
    const text = termText(sess.t.term, 400);
    if (!text.trim()) { q('.aiError').textContent = 'The terminal is empty — run something first.'; return; }
    q('.aiError').textContent = '';
    q('.aiResult').hidden = true;
    const btn = q('.aiAsk');
    btn.disabled = true; btn.textContent = 'Analyzing…';
    try {
      const answer = await api.ai.analyze(v.connId, { kind: 'terminal', question: q('.aiInput').value.trim(), text });
      showAiAnswer(q('.tAiOut'), answer);
    } catch (err) {
      showAiError(q('.aiError'), err);
    } finally {
      btn.disabled = false; btn.textContent = '✦ Ask about output';
    }
  };
  q('.aiApprove').onclick = () => {
    const cmd = q('.aiCmd').value.trim();
    if (!cmd) return;
    runInTerminal(cmd + '\r');
    q('.aiResult').hidden = true;
    q('.aiInput').value = '';
  };
  q('.aiCancel').onclick = () => { q('.aiResult').hidden = true; };

  // ---- metrics ----
  const gb = n => (n / 1e9).toFixed(1) + 'G';
  v.pollMetrics = async () => {
    try {
      const m = await api.ssh.metrics(v.connId);
      const pct = (u, t) => Math.round((u / t) * 100) + '%';
      q('.mCpu').textContent = m.cpu == null ? '—' : m.cpu + '%';
      if (m.memTotal) q('.mMem').textContent = `${pct(m.memUsed, m.memTotal)} (${gb(m.memUsed)}/${gb(m.memTotal)})`;
      if (m.diskTotal) {
        q('.mDisk').textContent = `${pct(m.diskUsed, m.diskTotal)} (${gb(m.diskUsed)}/${gb(m.diskTotal)})`;
        q('.fdisk').textContent = `Disk ${gb(m.diskUsed)} / ${gb(m.diskTotal)} (${pct(m.diskUsed, m.diskTotal)})`;
      }
      v.checkAlerts?.({ cpu: m.cpu, mem: m.memTotal ? (m.memUsed / m.memTotal) * 100 : null, disk: m.diskTotal ? (m.diskUsed / m.diskTotal) * 100 : null });
    } catch { /* unsupported OS (e.g. Windows): leave dashes */ }
  };

  // ---- metrics tab: cards with 270° gauges, alerts, actions, top processes ----
  const RING = 2 * Math.PI * 42, ARC = RING * 0.75;
  const KNAME = { cpu: 'CPU', mem: 'Memory', disk: 'Disk' };
  const card = k => q(`.gcard[data-k="${k}"]`);
  const pctOf = (u, t) => (t ? (u / t) * 100 : null);
  function setGauge(k, pct) {
    const g = card(k);
    const val = pct == null || !Number.isFinite(pct) ? null : Math.max(0, Math.min(100, pct));
    g.querySelector('.gtrack').style.strokeDasharray = `${ARC} ${RING}`;
    g.querySelector('.gbar').style.strokeDasharray = `${ARC * (val ?? 0) / 100} ${RING}`;
    g.classList.toggle('hot', val >= 90);
    g.classList.toggle('warm', val >= 70 && val < 90);
    g.querySelector('.gval b').textContent = val == null ? '—' : (val < 10 ? val.toFixed(1) : Math.round(val)) + '%';
  }
  const fmtMem = b => (b == null ? '—' : b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(0) + ' MB');
  const fmtDisk = b => (b == null ? '—' : b >= 1e12 ? (b / 1e12).toFixed(1) + 'T' : b >= 1e9 ? (b / 1e9).toFixed(1) + 'G' : (b / 1e6).toFixed(0) + 'M');
  const span = (cls, text) => el('span', { className: cls, textContent: text });

  // Alerts: off until the user turns one on. Checked on every metrics poll (5 s) while connected,
  // even when this server isn't on screen. One notification per crossing; re-arms 5 points below.
  v.alerts = { cpu: { on: false, threshold: 90 }, mem: { on: false, threshold: 90 }, disk: { on: false, threshold: 90 }, ...(s.alerts || {}) };
  v.hasAlerts = () => Object.values(v.alerts).some(a => a.on);
  const firing = {};
  function renderAlertBtns() {
    for (const k of ['cpu', 'mem', 'disk']) {
      const a = v.alerts[k], b = card(k).querySelector('.galert');
      b.textContent = a.on ? `🔔 Alert > ${a.threshold}%` : '🔔 Set alert';
      b.classList.toggle('on', a.on);
      card(k).classList.toggle('alerting', !!(a.on && firing[k]));
    }
  }
  function checkAlerts(vals) {
    const before = JSON.stringify([...(alertState.get(s.id) || new Map()).keys()]);
    const state = alertState.get(s.id) || new Map();
    for (const k of ['cpu', 'mem', 'disk']) {
      const a = v.alerts[k], val = vals[k];
      if (!a.on || val == null) { firing[k] = false; state.delete(k); continue; }
      if (val >= a.threshold && !firing[k]) {
        firing[k] = true;
        state.set(k, { val, threshold: a.threshold, since: Date.now() });
        const msg = `${s.name}: ${KNAME[k]} at ${Math.round(val)}% (alert above ${a.threshold}%)`;
        toast('🔔 ' + msg, true);
        if (!isMuted(s.id)) notify('EranTerm alert', msg);
      } else if (val < a.threshold - 5) { firing[k] = false; state.delete(k); }
      else if (firing[k]) state.set(k, { ...state.get(k), val }); // keep the latest value for the tooltip
    }
    alertState.set(s.id, state);
    renderAlertBtns();
    // home table: redraw when the set of firing alerts changed (values refresh on the next redraw)
    if (!$('#home').hidden && JSON.stringify([...state.keys()]) !== before) renderServers();
  }
  for (const k of ['cpu', 'mem', 'disk']) {
    card(k).querySelector('.galert').onclick = async () => {
      const a = v.alerts[k];
      const on = el('input', { type: 'checkbox', checked: a.on });
      const th = el('input', { type: 'number', min: 1, max: 99, value: a.threshold, className: 'num' });
      const okd = await ask({
        title: `${KNAME[k]} alert — ${s.name}`, ok: 'Save',
        body: [
          el('label', { className: 'row' }, on, ` Alert me when ${KNAME[k]} usage is above`),
          el('label', { className: 'row' }, th, ' %'),
          el('p', { className: 'hint', textContent: 'Checked every 5 s while this server is connected (also when you are on another tab). You get one notification each time it crosses the limit.' }),
        ],
      });
      if (!okd) return;
      v.alerts = await api.servers.setAlerts(s.id, { ...v.alerts, [k]: { on: on.checked, threshold: th.value } });
      s.alerts = v.alerts;
      firing[k] = false;
      alertState.get(s.id)?.delete(k);
      const hs = servers.find(x => x.id === s.id); // keep the home table's copy in step
      if (hs) hs.alerts = v.alerts;
      renderAlertBtns();
      toast(v.alerts[k].on ? `${KNAME[k]} alert on: above ${v.alerts[k].threshold}%` : `${KNAME[k]} alert off`);
    };
  }
  renderAlertBtns();

  // ---- load + render ----
  v.stSort = 'cpu';
  let statsBusy = false, last = null;
  async function loadStats() {
    if (!v.connId || statsBusy) return;
    statsBusy = true;
    q('.stReload').disabled = true;
    q('.stTime').textContent = 'measuring…';
    try {
      const open = ioOpen(); // a collapsed section isn't measured
      const io = (open.net || open.disk) && api.ssh.io(v.connId).catch(() => null); // about 1 s: shown when it arrives, after the rest
      const nq = open.net && api.ssh.netq(v.connId, pingTarget()).catch(err => ({ error: cleanErr(err) })); // about 2 s
      const [m, t] = await Promise.all([api.ssh.metrics(v.connId), api.ssh.top(v.connId, v.stSort)]);
      last = { m, t };
      const memPct = pctOf(m.memUsed, m.memTotal), diskPct = pctOf(m.diskUsed, m.diskTotal);
      setGauge('cpu', m.cpu); setGauge('mem', memPct); setGauge('disk', diskPct);
      q('.gUptime').textContent = t.uptime || '—';
      q('.gCores').replaceChildren(...(t.cores ? ['CPU cores: ', el('b', { textContent: t.cores })] : []),
        ...(t.load ? [`   ·   Load ${t.load.map(x => x.toFixed(2)).join(' / ')}`] : []));
      q('.gMemUsed').replaceChildren(fmtMem(m.memUsed), span('muted', ` / ${fmtMem(m.memTotal)}`));
      q('.gMemAvail').textContent = fmtMem(t.memAvail ?? (m.memTotal != null ? m.memTotal - m.memUsed : null));
      q('.gSwap').textContent = t.swapTotal ? `${fmtMem(t.swapUsed)} / ${fmtMem(t.swapTotal)}` : 'none';
      q('.gDiskUsed').replaceChildren(fmtDisk(m.diskUsed), span('muted', ` / ${fmtDisk(m.diskTotal)}`));
      q('.gDiskAvail').textContent = fmtDisk(m.diskTotal != null ? m.diskTotal - m.diskUsed : null);
      q('.stinfo').textContent = t.procs.length ? `top ${t.procs.length} by ${v.stSort === 'mem' ? 'memory' : 'CPU'}` : '';
      renderProcs(t.procs);
      checkAlerts({ cpu: m.cpu, mem: memPct, disk: diskPct });
      for (const [draw, data] of [[renderIo, io && await io], [renderNetq, nq && await nq]]) if (data !== false) {
        try { draw(data); } catch (err) { console.error('Metrics:', err); } // one card failing leaves the rest measured
      }
      q('.stTime').textContent = 'measured ' + new Date().toLocaleTimeString();
    } catch (err) {
      q('.stTime').textContent = '';
      toast(`Metrics: ${cleanErr(err)}`, true);
    } finally {
      statsBusy = false;
      q('.stReload').disabled = false;
    }
  }
  const bar = pct => el('span', { className: 'pbar' }, el('i', { style: `width:${Math.min(100, Math.max(0, pct))}%` }));
  // Network + disk I/O. Linux: per disk as iostat -x (reads / writes per second, throughput, await, %util); macOS iostat has no read / write split.
  const fmtRate = b => (!Number.isFinite(b) ? '—' : b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB/s' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB/s'
    : b >= 1024 ? (b / 1024).toFixed(1) + ' KB/s' : Math.round(b) + ' B/s');
  const fmtGb = b => { const g = b / 1e9; return `${g < 10 ? g.toFixed(1) : Math.round(g).toLocaleString('en-US')} GB`; }; // disk size, as sold (1 GB = 10^9 bytes)
  const n1 = x => (!Number.isFinite(x) ? '—' : x >= 1e6 ? (x / 1e6).toFixed(2) + 'M' : x >= 1e4 ? (x / 1e3).toFixed(1) + 'k' : x >= 100 ? Math.round(x) : x.toFixed(1));
  const td = (text, title) => el('td', { className: 'r mono', textContent: text, title: title || '' });
  const total = (label, value, title) => el('div', { title: title || '' }, el('small', { textContent: label }), el('b', { textContent: value }));
  const noRows = (cols, text) => [el('tr', {}, el('td', { colSpan: cols, className: 'muted', textContent: text }))];
  // Foldable sections, the same on every server (localStorage ioOpen: { procs, net, disk }). Top Processes starts open,
  // Network and Disk I/O collapsed. A collapsed Network / Disk I/O isn't measured (the 1 s sample, the 2 s ping);
  // the process list still is: the same command gives the uptime, load, cores and swap of the gauges.
  const IO_DEFAULT = { procs: true, net: false, disk: false };
  const ioOpen = () => { try { return { ...IO_DEFAULT, ...JSON.parse(localStorage.getItem('ioOpen')) }; } catch { return { ...IO_DEFAULT }; } };
  const paintIoFold = () => {
    const open = ioOpen();
    for (const h of root.querySelectorAll('.iofold')) {
      const on = !!open[h.dataset.k];
      q(`.iosec[data-k="${h.dataset.k}"]`).hidden = !on;
      h.querySelector('.iocaret').textContent = on ? '▾' : '▸';
      h.setAttribute('aria-expanded', String(on));
      h.querySelector('.iofoldnote').textContent = on ? '' : h.dataset.k === 'procs' ? 'collapsed' : 'collapsed: not measured';
      const info = h.querySelector('.stinfo'); if (info) info.hidden = !on; // "top 15 by CPU" only with the list
    }
    q('.nTarget').hidden = !open.net;
  };
  const toggleIo = k => {
    const open = ioOpen();
    open[k] = !open[k];
    try { localStorage.setItem('ioOpen', JSON.stringify(open)); } catch { /* not remembered */ }
    for (const x of views.values()) x.paintIoFold?.(); // the same on every open server page
    if (open[k] && k !== 'procs') loadStats(); // opened: measure it now (the process list is always measured)
  };
  for (const h of root.querySelectorAll('.iofold')) {
    h.onclick = e => { if (!e.target.closest('button')) toggleIo(h.dataset.k); }; // the Ping target button keeps its own click
    h.onkeydown = e => { if (e.target === h && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleIo(h.dataset.k); } };
  }
  v.paintIoFold = paintIoFold;
  paintIoFold();
  // Ping target per server (localStorage pingTargets: { server id: host }); none = the server's default gateway.
  const pingTargets = () => { try { return JSON.parse(localStorage.getItem('pingTargets')) || {}; } catch { return {}; } };
  const pingTarget = () => pingTargets()[s.id] || '';
  q('.nTarget').onclick = async () => {
    const input = el('input', { value: pingTarget(), placeholder: 'Default gateway', spellcheck: false });
    const okd = ask({ title: `Ping target — ${s.name}`, ok: 'Save', body: [
      el('label', { className: 'row' }, 'Host or IP the server pings: ', input),
      el('p', { className: 'hint', textContent: 'Latency, jitter and packet loss are measured from the server to this host: 10 pings, 0.2 s apart, each time the tab measures. Leave it empty for the server\'s default gateway (its first hop). Use a far host (e.g. 8.8.8.8, another data center) to measure the whole path.' })] });
    input.focus();
    if (!(await okd)) return;
    const t = input.value.trim();
    if (t && !/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(t)) return toast('Enter a host name or IP address', true);
    const all = pingTargets();
    if (t) all[s.id] = t; else delete all[s.id];
    try { localStorage.setItem('pingTargets', JSON.stringify(all)); } catch { /* not remembered */ }
    loadStats();
  };
  const ms = x => (!Number.isFinite(x) ? '—' : (x < 10 ? x.toFixed(2) : x < 100 ? x.toFixed(1) : Math.round(x)) + ' ms');
  function renderNetq(nq) {
    const p = nq?.ping, ok = p && !p.error && p.sent;
    const tile = (label, value, sub, cls = '', title = '') => el('div', { className: 'qtile', title },
      el('small', { textContent: label }), el('b', { className: cls, textContent: value }), el('small', { className: 'qsub muted', textContent: sub || '' }));
    const lvl = (x, warn, bad) => (x == null ? '' : x >= bad ? 'bad' : x >= warn ? 'warn' : '');
    q('.nqual').replaceChildren(
      tile('Latency', ok && p.avg != null ? ms(p.avg) : '—', ok && p.min != null ? `min ${ms(p.min)} · max ${ms(p.max)}` : '', ok ? lvl(p.avg, 100, 300) : '', 'Average round trip of the pings from the server'),
      tile('Jitter', ok && p.jitter != null ? ms(p.jitter) : '—', 'change between pings', ok ? lvl(p.jitter, 20, 50) : '', 'Average change in round trip from one ping to the next'),
      tile('Packet loss', ok && Number.isFinite(p.loss) ? `${+p.loss.toFixed(1)}%` : '—', ok ? `${p.received} of ${p.sent} answered` : '', ok ? lvl(p.loss, 0.1, 5) : '', 'Pings that got no answer'),
      tile('From this computer', ms(nq?.appMs), 'to the SSH port', lvl(nq?.appMs, 150, 400), 'Time to open a TCP connection from EranTerm to the server (median of 3). — = the server is not reachable directly (e.g. through a jump host).'));
    q('.nTarget').textContent = `⌖ ${p?.target ? `Ping: ${p.target}${p.auto ? ' (gateway)' : ''}` : 'Ping target'}`;
    q('.nNote').textContent = !nq ? '' : nq.error ? `Network quality: ${nq.error}` : p?.error ? `Ping from the server${p.target ? ` to ${p.target}` : ''}: ${p.error}`
      : `Latency, jitter and loss: ${p.sent} pings from the server to ${p.target}${p.auto ? ' (its default gateway)' : ''}. Bandwidth = link speed per interface; throughput = ↓ / ↑ now.`;
  }
  function renderIo(io) {
    const none = !io?.interval;
    const nt = io?.netTotal, lvl = (x, warn, bad) => (x >= bad ? 'bad' : x >= warn ? 'warn' : '');
    const big = (label, value, title, cls = '') => { const d = total(label, value, title); d.querySelector('b').className = cls; return d; };
    q('.nTotals').replaceChildren(
      big('↓ Received', none ? '—' : fmtRate(nt.rx)), big('↑ Sent', none ? '—' : fmtRate(nt.tx)),
      big('Packets', none || !Number.isFinite(nt.pps) ? '—' : `${n1(nt.pps)}/s`, 'Received and sent together'),
      big('TCP retransmits', none || nt.retrans == null ? '—' : nt.retrans.toFixed(2) + '%', 'TCP segments sent again because the first copy was lost or late: packet loss on the server\'s real traffic (Linux only)', none || nt.retrans == null ? '' : lvl(nt.retrans, 1, 5)),
      big('Errors / Drops', none || !Number.isFinite(nt.errs) ? '—' : `${n1(nt.errs)} / ${n1(nt.drops)} per s`, 'Packets with errors, and packets dropped, per second', none ? '' : lvl(nt.errs + nt.drops, 0.01, 10)));
    const link = mb => (mb == null ? '—' : mb >= 1000 ? `${+(mb / 1000).toFixed(1)} Gb/s` : `${mb} Mb/s`);
    q('.nRows').replaceChildren(...(none || !io.net.length ? noRows(8, none ? 'Not available on this server.' : 'No network interfaces in use.')
      : io.net.map(x => el('tr', { className: x.virtual || x.master ? 'virt' : '', title: x.master ? `Part of ${x.master}: its traffic is counted on ${x.master}, so it is not in the totals again`
        : x.virtual ? 'Virtual / tunnel interface: its traffic is already counted on a real one, so it is not in the totals' : '' },
        el('td', { className: 'mono', textContent: x.name + (x.master ? ` (in ${x.master})` : x.virtual ? ' (virtual)' : '') }),
        td(link(x.speed), x.speed == null ? 'Link speed unknown (virtual interface, or not reported by this OS)' : ''), td(fmtRate(x.rx)), td(fmtRate(x.tx)),
        x.util == null ? td('—') : el('td', { className: 'r pcell' }, el('span', { className: 'mono pv' + (x.util >= 80 ? ' hotv' : ''), textContent: (x.util < 10 ? x.util.toFixed(1) : Math.round(x.util)) + '%' }), bar(x.util)),
        td(n1(x.pps)), td(n1(x.errs)), td(n1(x.drops))))));
    const mac = !none && io.disks.some(d => d.tps != null);
    q('.dHead').replaceChildren(el('tr', {}, ...(mac ? ['Disk', 'Transfers/s', 'KB / transfer', 'Throughput'] : ['Disk', 'r/s', 'w/s', 'Read', 'Write', 'await', '%util'])
      .map((h, i) => el('th', { className: i ? 'r' : '', textContent: h, title: { 'r/s': 'Reads per second', 'w/s': 'Writes per second', await: 'Average time per request (queue + service), in ms', '%util': 'Share of the time the disk was busy' }[h] || '' }))));
    const dt = io?.diskTotal;
    q('.dTotals').replaceChildren(...(none ? [total('Read', '—'), total('Write', '—')] : mac
      ? [total('Throughput', fmtRate(dt.bs), 'Read and write together (macOS iostat does not split them)'), total('Transfers', `${n1(dt.tps)}/s`)]
      : [total('Read', fmtRate(dt.rbs), `${n1(dt.rps)} reads/s`), total('Write', fmtRate(dt.wbs), `${n1(dt.wps)} writes/s`), total('Busiest disk', `${Math.round(dt.util)}%`, 'The highest %util of the disks')]));
    q('.dRows').replaceChildren(...(none || !io.disks.length ? noRows(mac ? 4 : 7, none ? 'Not available on this server.' : 'No disks found.')
      : io.disks.map(d => el('tr', {}, el('td', { className: 'mono', title: d.size ? `${d.name}: ${fmtGb(d.size)} (${(d.size / 1073741824).toFixed(1)} GiB)` : '' },
        d.name, d.size ? el('span', { className: 'dsize muted', textContent: fmtGb(d.size) }) : null), ...(mac
        ? [td(n1(d.tps)), td(n1(d.kbt)), td(fmtRate(d.bs))]
        : [td(n1(d.rps)), td(n1(d.wps)), td(fmtRate(d.rbs)), td(fmtRate(d.wbs)), td(ms(d.await)),
          el('td', { className: 'r pcell' }, el('span', { className: 'mono pv' + (d.util >= 90 ? ' hotv' : ''), textContent: Math.round(d.util) + '%' }), bar(d.util))])))));
  }
  function renderProcs(procs) {
    for (const th of root.querySelectorAll('.sttable th.sortable')) {
      th.classList.toggle('on', th.dataset.sort === v.stSort);
      th.querySelector('.sorti').textContent = th.dataset.sort === v.stSort ? '▼' : '⇅';
    }
    if (!procs.length) {
      q('.stRows').replaceChildren(el('tr', {}, el('td', { colSpan: 5, className: 'muted', textContent: 'No process list (ps not available on this server).' })));
      return;
    }
    q('.stRows').replaceChildren(...procs.map(p => {
      const name = p.command.split('/').pop() || p.command; // macOS ps shows full paths
      return el('tr', {},
        el('td', { className: 'r mono', textContent: p.pid }),
        el('td', { className: 'pname', title: `${p.command}\nuser: ${p.user} · RSS ${fmtMem(p.rss)}` },
          el('b', { textContent: name }), span('muted puser', p.user)),
        el('td', { className: 'pcell', title: `${p.cpuCores.toFixed(2)} CPU cores in use` }, span('mono pv' + (p.cpu >= 50 ? ' hotv' : ''), p.cpu.toFixed(1) + '%'), bar(p.cpu)),
        el('td', { className: 'pcell mem' }, span('mono pv', p.mem.toFixed(1) + '%'), bar(p.mem)),
        el('td', { className: 'r' }, iconBtn('🗑', `End process ${p.pid}`, () => killProc(p), 'icon danger pkill')));
    }));
  }
  for (const th of root.querySelectorAll('.sttable th.sortable')) {
    th.onclick = () => { v.stSort = th.dataset.sort; loadStats(); };
  }

  async function killProc(p) {
    const force = el('input', { type: 'checkbox' });
    const okd = await ask({
      title: `End process ${p.pid}?`, ok: 'End process', danger: true,
      body: [
        el('p', { className: 'mono actcmd', textContent: p.command }),
        el('p', { className: 'hint', textContent: `User ${p.user} · CPU ${p.cpu}% · Memory ${p.mem}%. Sends SIGTERM so it can shut down cleanly. Uses sudo if the process isn't yours.` }),
        el('label', { className: 'row' }, force, ' Force kill (SIGKILL) — stops it immediately, no clean-up'),
      ],
    });
    if (!okd) return;
    try {
      await api.ssh.kill(v.connId, p.pid, force.checked);
      toast(`Sent ${force.checked ? 'SIGKILL' : 'SIGTERM'} to ${p.pid} (${p.command.split('/').pop()})`);
      setTimeout(loadStats, 800);
    } catch (err) { toast(`Kill ${p.pid}: ${cleanErr(err)}`, true); }
  }

  q('.memClear').onclick = async () => {
    const okd = await ask({
      title: `Clear cache / buffers on ${s.name}?`, ok: 'Clear cache',
      body: [
        el('p', { textContent: 'Frees memory used for cached file data (Linux: sync + drop_caches, macOS: purge). Running programs keep their memory; nothing is deleted.' }),
        el('p', { className: 'hint', textContent: 'Disk reads are slower for a while as the cache refills. Needs root (sudo).' }),
      ],
    });
    if (!okd) return;
    const before = last?.t.memAvail;
    const btn = q('.memClear');
    btn.disabled = true;
    try {
      await api.maint.dropCaches(v.connId);
      await loadStats();
      const after = last?.t.memAvail;
      toast('Cache cleared.' + (before != null && after != null ? ` Available memory ${fmtMem(before)} → ${fmtMem(after)}.` : ''));
    } catch (err) { toast(`Clear cache: ${cleanErr(err)}`, true); }
    finally { btn.disabled = false; }
  };

  // Disk clean: scan first (shows what each category would free), user picks, then delete.
  q('.diskClean').onclick = async () => {
    const list = el('div', { className: 'cleanlist' }, el('p', { className: 'muted', textContent: 'Scanning… (measuring what can be freed)' }));
    const total = el('p', { className: 'hint' });
    const boxes = [];
    const sumSel = () => {
      const n = boxes.filter(b => b.chk.checked).reduce((x, b) => x + (b.bytes || 0), 0);
      total.textContent = `Selected: about ${fmtDisk(n)} to free. Deleted files can't be recovered.`;
      $('#actDlg .actOk').disabled = !boxes.some(b => b.chk.checked);
    };
    const pending = ask({ title: `Clean disk on ${s.name}`, ok: 'Delete selected', danger: true, okDisabled: true,
      body: [list, total, el('p', { className: 'hint', textContent: 'Only these fixed locations are touched; current logs and recent temp files are kept. Needs root (sudo) for system folders.' })] });
    api.maint.scanDisk(v.connId).then(items => {
      list.replaceChildren(...items.map(i => {
        const chk = el('input', { type: 'checkbox', checked: i.id !== 'pkg' && (i.bytes ?? 0) > 0, onchange: sumSel });
        boxes.push({ id: i.id, chk, bytes: i.bytes });
        return el('label', { className: 'row cleanitem' }, chk,
          el('span', { className: 'grow' }, el('b', { textContent: i.label }), el('small', { className: 'muted', textContent: i.detail })),
          el('span', { className: 'mono', textContent: i.bytes == null ? '?' : fmtDisk(i.bytes) }));
      }));
      sumSel();
    }).catch(err => list.replaceChildren(el('p', { className: 'error', textContent: `Scan failed: ${cleanErr(err)}` })));
    if (!(await pending)) return;
    const ids = boxes.filter(b => b.chk.checked).map(b => b.id);
    if (!ids.length) return;
    const before = last?.m.diskUsed;
    const btn = q('.diskClean');
    btn.disabled = true;
    toast('Cleaning disk…');
    try {
      await api.maint.cleanDisk(v.connId, ids);
      await loadStats();
      const after = last?.m.diskUsed;
      toast('Disk cleaned.' + (before != null && after != null ? ` Freed about ${fmtDisk(Math.max(0, before - after))}.` : ''));
    } catch (err) { toast(`Clean disk: ${cleanErr(err)}`, true); }
    finally { btn.disabled = false; }
  };

  q('.stReload').onclick = loadStats;
  let statsTimer = null;
  q('.stAuto').onchange = () => {
    clearInterval(statsTimer);
    const ms = Number(q('.stAuto').value);
    // only while this server page and its Metrics tab are on screen
    statsTimer = ms ? setInterval(() => { if (v.panel === 'stats' && !root.hidden) loadStats(); }, ms) : null;
  };
  v.checkAlerts = checkAlerts;

  // ---- Inventory: one table per section, loaded on first open, cached for this page ----
  const INV_WIDE = new Set(['loc', 'desc', 'vendor', 'id']); // long text columns: one line with an ellipsis (full text in the tooltip), like cmd
  const sumPeek = d => d.summary.slice(0, 3).map(x => [invFmt(x.v, x.t), x.label.toLowerCase()]); // card numbers = the section's summary
  // [key, title, default sort column, sort direction, card: {cat, icon path, color class, peek(data) → [[value, label], …]}]
  const INV_TABS = [
    ['capacity', 'Capacity & mounts', 'mount', 1, { cat: 'STORAGE', icon: 'M5 3h14v18H5z M5 9h14 M5 15h14 M8 6h3 M8 12h3 M8 18h3', cls: 'g-disk',
      peek: d => {
        const full = d.rows.reduce((a, r) => (r.pct > (a?.pct ?? -1) ? r : a), null);
        return [[d.rows.length, d.rows.length === 1 ? 'mount' : 'mounts'], full && [`${full.pct}%`, `fullest: ${full.mount}`],
          [invFmt(d.summary.find(x => x.label === 'Memory')?.v, 'bytes'), 'memory']];
      } }],
    ['processes', 'Processes', 'cpu', -1, { cat: 'RUNNING', icon: 'M3 12h4l3-8 4 16 3-8h4', cls: 'g-cpu',
      peek: d => {
        const top = d.rows.reduce((a, r) => ((r.cpu ?? -1) > (a?.cpu ?? -1) ? r : a), null);
        const name = top?.name || '';
        return [[d.rows.length, 'processes'], top && [`${top.cpu}%`, `top CPU: ${name}`]];
      } }],
    ['services', 'Services', 'name', 1, { cat: 'BACKGROUND', cls: 'g-svc', peek: sumPeek,
      icon: 'M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M4.9 4.9l2.1 2.1 M17 17l2.1 2.1 M4.9 19.1 7 17 M17 7l2.1-2.1' }],
    ['startup', 'Startup', 'type', 1, { cat: 'AUTO-START', cls: 'g-start', peek: sumPeek, icon: 'M12 3v8 M6.3 6.8a8 8 0 1 0 11.4 0' }],
    ['packages', 'Packages', 'name', 1, { cat: 'SOFTWARE', cls: 'g-pkg', peek: sumPeek, icon: 'M3 7l9-4 9 4-9 4-9-4z M3 7v10l9 4 9-4V7 M12 11v10' }],
    ['apps', 'Apps', 'name', 1, { cat: 'INSTALLED BY USERS', cls: 'g-apps', peek: sumPeek, icon: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z' }],
    ['devices', 'Devices', 'type', 1, { cat: 'HARDWARE', cls: 'g-dev', peek: sumPeek, icon: 'M4 6h16v10H4z M8 20h8 M12 16v4 M7 9h2 M7 12h4' }],
  ];
  // busy: sections loading now. open: the expanded card (cards view).
  // pick: per section, the label of the counter tile used as a filter (kept across refreshes).
  const inv = { tab: 'capacity', data: {}, at: {}, sort: {}, busy: new Set(), view: invView(), open: null, pick: {} };
  const invPicked = d => d.summary.find(x => x.q && x.label === inv.pick[inv.tab]); // gone after a refresh = no filter
  const fmtAge = x => (x == null ? '—' : x < 60 ? `${x}s` : x < 3600 ? `${Math.floor(x / 60)}m` : x < 86400
    ? `${Math.floor(x / 3600)}h ${Math.floor((x % 3600) / 60)}m` : `${Math.floor(x / 86400)}d ${Math.floor((x % 86400) / 3600)}h`);
  const invFmt = (val, t) => (val == null || val === '' ? '—' : t === 'bytes' ? fmtSize(val) : t === 'pct' ? `${val}%`
    : t === 'dur' ? fmtAge(val) : t === 'num' ? Number(val).toLocaleString() : String(val));
  const invRows = () => {
    const d = inv.data[inv.tab];
    if (!d) return [];
    const f = q('.invFilter').value.trim().toLowerCase();
    const pick = invPicked(d)?.q.map(([k, re]) => [k, new RegExp(re, 'i')]);
    let rows = pick ? d.rows.filter(r => pick.every(([k, re]) => re.test(String(r[k] ?? '')))) : d.rows.slice();
    if (f) rows = rows.filter(r => d.cols.some(c => String(r[c.k] ?? '').toLowerCase().includes(f)));
    const [k, dir] = inv.sort[inv.tab] || INV_TABS.find(x => x[0] === inv.tab).slice(2);
    return rows.sort((a, b) => {
      const x = a[k], y = b[k];
      if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; // blanks last
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir;
    });
  };
  // The summary + table block: moved into the open card in cards view, so keep a reference (q() only finds it while attached).
  const ib = q('.invbody'), iq = sel => ib.querySelector(sel);
  const invCard = ([k, title, , , c]) => {
    const d = inv.data[k], open = inv.view === 'cards' && inv.open === k;
    const icon = el('span', { className: 'gicon' });
    icon.innerHTML = `<svg class="gicon" viewBox="0 0 24 24"><path d="${c.icon}"/></svg>`;
    return el('section', { className: `gcard invcard ${c.cls}` + (open ? ' open' : ''), title: open ? 'Click the header to collapse' : 'Click to expand',
      onclick: e => { if (open && !e.target.closest('.ghead')) return; inv.open = open ? null : k; inv.tab = k; paintInv(); if (!d) loadInv(); } },
      el('header', { className: 'ghead' }, icon.firstChild, el('div', {}, el('small', { textContent: c.cat }), el('b', { textContent: title })),
        el('span', { className: 'grow' }), el('span', { className: 'muted invchev', textContent: open ? '▾' : '▸' })),
      el('div', { className: 'invpeek' }, ...(d ? c.peek(d).filter(Boolean).map(([val, lab]) => el('div', {}, el('b', { textContent: String(val) }), el('small', { textContent: lab })))
        : [el('small', { className: 'muted', textContent: inv.busy.has(k) ? 'loading…' : 'not loaded' })])),
      open ? ib : null);
  };
  function paintInv() {
    const cards = inv.view === 'cards';
    root.querySelectorAll('.invview button').forEach(b => b.classList.toggle('on', b.dataset.view === inv.view));
    q('.invtabs').hidden = cards;
    q('.invcards').hidden = !cards;
    if (cards) q('.invcards').replaceChildren(...INV_TABS.map(invCard));
    if (!cards || !inv.open) q('.invcards').after(ib); // under the tabs, or parked (hidden) when no card is open
    ib.hidden = cards && !inv.open;
    q('.invFilter').disabled = q('.invCsv').disabled = cards && !inv.open;
    q('.invClear').disabled = !q('.invFilter').value && !Object.values(inv.pick).some(Boolean);
    q('.invtabs').replaceChildren(...INV_TABS.map(([k, l]) => el('button', { type: 'button', className: inv.tab === k ? 'on' : '', textContent: l,
      onclick: () => { inv.tab = k; paintInv(); if (!inv.data[k]) loadInv(); } })));
    const d = inv.data[inv.tab];
    const busy = inv.busy.has(inv.tab);
    q('.invTime').textContent = busy ? 'loading…' : inv.at[inv.tab] ? 'loaded ' + new Date(inv.at[inv.tab]).toLocaleTimeString() : '';
    q('.invReload').disabled = busy;
    // Counter tiles with a filter (x.q) or the total (x.all) are buttons: a counter shows only its rows, the total
    // (or the active counter again) shows them all.
    const picked = d && invPicked(d);
    iq('.invsum').replaceChildren(...(d?.summary || []).map(x => {
      const on = x.q ? picked === x : !!x.all && !picked;
      const tile = el(x.q || x.all ? 'button' : 'div', { className: (x.q || x.all ? 'pick' : '') + (on ? ' on' : ''),
        title: x.q ? (on ? 'Click to show all rows' : `Show only: ${x.label}`) : x.all ? 'Show all rows' : String(x.v ?? '') },
      el('small', { textContent: x.label }), el('b', { className: x.t ? 'mono' : '', textContent: invFmt(x.v, x.t) }));
      if (x.q || x.all) {
        tile.type = 'button';
        tile.onclick = e => { e.stopPropagation(); inv.pick[inv.tab] = x.q && !on ? x.label : null; paintInv(); };
      }
      return tile;
    }));
    if (!d) {
      iq('.invmsg').textContent = busy ? 'Loading… (on Windows the first load can take up to a minute)' : '';
      iq('.invtable thead').replaceChildren(); iq('.invtable tbody').replaceChildren(); return;
    }
    const [sk, sdir] = inv.sort[inv.tab] || INV_TABS.find(x => x[0] === inv.tab).slice(2);
    const act = INV_ACTIONS[inv.tab]; // per-row buttons (Services, Processes)
    iq('.invtable thead').replaceChildren(el('tr', {}, ...d.cols.map(c => el('th', {
      className: (c.t ? 'r ' : '') + (c.k === sk ? 'on' : ''), textContent: c.label + (c.k === sk ? (sdir > 0 ? ' ▲' : ' ▼') : ''),
      title: 'Sort by ' + c.label,
      onclick: () => { inv.sort[inv.tab] = [c.k, c.k === sk ? -sdir : c.t ? -1 : 1]; paintInv(); },
    })), act ? el('th', { className: 'r invact' }) : null));
    const rows = invRows();
    iq('.invmsg').textContent = !d.rows.length ? 'Nothing found on this server.'
      : rows.length < d.rows.length ? `${rows.length} of ${d.rows.length} rows shown${picked ? ` (${picked.label}${q('.invFilter').value.trim() ? ' + text filter' : ''})` : ''}.` : '';
    iq('.invtable tbody').replaceChildren(...rows.map(r => el('tr', {}, ...d.cols.map(c => {
      const txt = invFmt(r[c.k], c.t);
      if (c.k === 'pct' && r.pct != null) { // usage bar for disks
        const bar = el('span', { className: 'invbar' + (r.pct >= 90 ? ' bad' : r.pct >= 75 ? ' warn' : '') }, el('i'));
        bar.firstChild.style.width = `${Math.min(100, r.pct)}%`;
        return el('td', { className: 'r' }, bar, txt);
      }
      return el('td', { className: c.t ? 'r mono' : c.k === 'cmd' ? 'wide mono' : INV_WIDE.has(c.k) ? 'wide' : '', textContent: txt, title: c.t ? '' : String(r[c.k] ?? '') });
    }), act ? el('td', { className: 'r actions invact' }, ...act(r)) : null)));
  }
  // ---- row actions: start / stop / restart a service, end a process (each asks first, then reloads its section) ----
  const SVC_VERB = { start: ['▶', 'Start'], stop: ['■', 'Stop'], restart: ['⟳', 'Restart'] };
  async function serviceAction(r, action) {
    const [, verb] = SVC_VERB[action];
    const okd = await ask({
      title: `${verb} service ${r.name}?`, ok: verb, danger: action !== 'start',
      body: [
        r.desc ? el('p', { textContent: r.desc }) : null,
        el('p', { className: 'hint', textContent: action === 'stop' ? 'Anything that depends on it stops working until it is started again. '
          + 'On Linux and for macOS system services this uses sudo; on Windows the login must be an administrator.'
          : 'On Linux and for macOS system services this uses sudo; on Windows the login must be an administrator.' }),
      ].filter(Boolean),
    });
    if (!okd) return;
    try {
      await api.ssh.service(v.connId, r.name, action, r.domain);
      toast(`${verb}: ${r.name}`);
    } catch (err) { toast(`${verb} ${r.name}: ${cleanErr(err)}`, true); }
    setTimeout(() => loadInv('services'), 1000); // let it settle before reading its state
  }
  async function invKill(r) {
    const force = el('input', { type: 'checkbox' });
    const okd = await ask({
      title: `End process ${r.pid}?`, ok: 'End process', danger: true,
      body: [
        el('p', { className: 'mono actcmd', textContent: r.cmd }),
        el('p', { className: 'hint', textContent: `User ${r.user || '—'} · CPU ${r.cpu ?? '—'}% · Memory ${r.mem ?? '—'}%. Asks it to exit cleanly first; `
          + 'other users\' processes need sudo (Linux / macOS) or an administrator login (Windows).' }),
        el('label', { className: 'row' }, force, ' Force kill — stops it immediately, no clean-up'),
      ],
    });
    if (!okd) return;
    try {
      await api.ssh.kill(v.connId, r.pid, force.checked);
      toast(`Ended ${r.pid} (${String(r.cmd).split(/\s/)[0].split(/[\\/]/).pop()})`);
    } catch (err) { toast(`End ${r.pid}: ${cleanErr(err)}`, true); }
    setTimeout(() => loadInv('processes'), 800);
  }
  const INV_ACTIONS = {
    services: r => (/^running$/i.test(r.state) ? ['stop', 'restart'] : ['start'])
      .map(a => iconBtn(SVC_VERB[a][0], `${SVC_VERB[a][1]} ${r.name}`, e => { e?.stopPropagation?.(); serviceAction(r, a); }, 'icon' + (a === 'start' ? '' : ' danger') + (a === 'restart' ? ' svc-restart' : ''))),
    processes: r => (r.pid > 4 ? [iconBtn('🗑', `End process ${r.pid}`, e => { e?.stopPropagation?.(); invKill(r); }, 'icon danger')] : []),
  };
  async function loadInv(tab = inv.tab) {
    if (!v.connId || inv.busy.has(tab)) return;
    inv.busy.add(tab); paintInv();
    try {
      inv.data[tab] = await api.ssh.inventory(v.connId, tab);
      inv.at[tab] = Date.now();
    } catch (e) { toast(`Inventory (${tab}): ${cleanErr(e)}`, true); }
    inv.busy.delete(tab); paintInv();
  }
  // Cards view shows a peek of every section, so it loads them all; tabs view loads only the open tab.
  const loadAllInv = (again = false) => { for (const [k] of INV_TABS) if (again || !inv.data[k]) loadInv(k); };
  v.invOpen = () => { paintInv(); if (inv.view === 'cards' && !inv.open) loadAllInv(); else if (!inv.data[inv.tab]) loadInv(); };
  root.querySelectorAll('.invview button').forEach(b => (b.onclick = () => { inv.view = b.dataset.view; v.invOpen(); }));
  q('.invReload').onclick = () => {
    if (inv.view === 'cards' && !inv.open) loadAllInv(true); else loadInv();
  };
  // Auto-refresh: only while this page and its Inventory panel are on screen (like Metrics). Starts at the Settings rate.
  let invTimer = null;
  q('.invAuto').onchange = () => {
    clearInterval(invTimer);
    const sec = Number(q('.invAuto').value);
    invTimer = sec ? setInterval(() => { if (v.connId && v.panel === 'inv' && !root.hidden) q('.invReload').onclick(); }, sec * 1000) : null;
  };
  q('.invAuto').value = String(invRefresh());
  q('.invAuto').onchange();
  q('.invFilter').oninput = paintInv;
  q('.invClear').onclick = () => { q('.invFilter').value = ''; inv.pick = {}; paintInv(); };
  q('.invCsv').onclick = () => {
    const d = inv.data[inv.tab];
    if (!d) return;
    const cell = x => (x == null ? '' : /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x));
    const csv = [d.cols.map(c => cell(c.label)), ...invRows().map(r => d.cols.map(c => cell(r[c.k])))].map(r => r.join(',')).join('\n');
    navigator.clipboard.writeText(csv).then(() => toast('Copied as CSV'));
  };

  // ---- lifecycle ----
  // ---- Docker tab (feature 'docker'): containers, running first; CPU / memory from docker stats; Logs / Shell open a terminal ----
  q('.navitem[data-panel="docker"]').hidden = !featureOn('docker') || !!s.local;
  const dk = { list: [], stats: {}, sudo: false, busy: false, statsBusy: false, err: '', timer: null, restarting: new Set() };
  async function loadDocker() {
    if (!v.connId || dk.busy) return;
    dk.busy = true;
    q('.dkReload').disabled = true;
    q('.dkTime').textContent = 'listing…';
    try {
      const r = await api.docker.list(v.connId);
      Object.assign(dk, { list: r.containers, sudo: r.sudo, err: '', statsBusy: r.containers.some(c => c.state === 'running') });
      paintDocker();
      q('.dkTime').textContent = 'listed ' + new Date().toLocaleTimeString();
      if (dk.statsBusy) { // docker stats takes ~2 s: the list shows first, the numbers follow
        dk.stats = await api.docker.stats(v.connId, dk.sudo).catch(() => dk.stats);
        dk.statsBusy = false;
        paintDocker();
      }
    } catch (err) {
      Object.assign(dk, { list: [], stats: {}, err: cleanErr(err), statsBusy: false });
      q('.dkTime').textContent = '';
      paintDocker();
    } finally {
      dk.busy = false;
      q('.dkReload').disabled = false;
    }
  }
  function paintDocker() {
    const f = q('.dkFilter').value.trim().toLowerCase(), all = q('.dkAll').checked;
    const running = dk.list.filter(c => c.state === 'running').length;
    const rows = dk.list.filter(c => (all || c.state === 'running') && (!f || [c.name, c.image, c.status, c.ports].some(x => x.toLowerCase().includes(f))));
    q('.dksum').textContent = dk.err || !dk.list.length ? '' : `${running} running · ${dk.list.length - running} stopped${dk.sudo ? ' · listed with sudo' : ''}`;
    q('.dkmsg').textContent = dk.err || (!dk.list.length ? (dk.busy ? '' : 'No containers on this server.')
      : !rows.length ? (f ? 'No container matches the filter.' : 'No running containers. Tick Show stopped to see the others.') : '');
    q('.dkmsg').classList.toggle('dkerr', !!dk.err);
    q('.dktable').hidden = !rows.length;
    const num = (v, txt) => [el('span', { className: 'mono pv' + (v >= 80 ? ' hotv' : ''), textContent: txt }), bar(v)];
    q('.dkRows').replaceChildren(...rows.map(c => {
      const st = dk.stats[c.name], run = c.state === 'running';
      const none = el('span', { className: 'muted', textContent: run && dk.statsBusy ? '…' : '—' });
      return el('tr', { className: run ? '' : 'dkoff', title: [`ID ${c.id}`, `Image ${c.image}`, c.command && `Command ${c.command}`, c.created && `Created ${c.created}`, c.portsFull && `Ports ${c.portsFull}`].filter(Boolean).join('\n') },
        el('td', { className: 'pname' }, el('span', { className: 'dkdot ' + c.state, title: c.state }), el('b', { textContent: c.name }), el('span', { className: 'muted puser', textContent: c.image })),
        el('td', {}, c.status.replace(/\s*\((?:healthy|unhealthy|health: starting)\)/, ''), c.health ? el('span', { className: 'badge dkh ' + c.health, textContent: c.health }) : null),
        el('td', { className: 'mono dkports', textContent: c.ports || '—' }),
        el('td', { className: 'pcell', title: run && st?.cpuCores != null ? `${st.cpuCores.toFixed(2)} CPUs in use${st.cpus ? ` of ${st.cpus}` : ''} (docker stats: ${(st.cpuCores * 100).toFixed(1)}%)` : '' }, ...(run && st?.cpu != null ? num(st.cpu, st.cpu.toFixed(1) + '%') : [none])),
        el('td', { className: 'pcell mem', title: st?.usage || '' }, ...(run && st?.mem != null ? num(st.mem, `${st.usage.split(' / ')[0]} · ${st.mem.toFixed(1)}%`) : [none.cloneNode(true)])),
        el('td', { className: 'r dkact' },
          iconBtn('≡ Logs', `Follow ${c.name}'s logs in a new terminal session`, () => dockTerm('logs', c), 'sm'),
          run ? iconBtn('›_ Shell', `Open a shell inside ${c.name} in a new terminal session`, () => dockTerm('shell', c), 'sm') : null,
          Object.assign(iconBtn(dk.restarting.has(c.name) ? 'Restarting…' : '⟳ Restart', run ? `Restart ${c.name}` : `Start ${c.name} (docker restart)`, () => dockRestart(c), 'sm'), { disabled: dk.restarting.has(c.name) })));
    }));
  }
  async function dockRestart(c) {
    const run = c.state === 'running';
    const okd = await ask({
      title: `Are you sure you want to ${run ? 'restart' : 'start'} ${c.name}?`, ok: run ? 'Yes, restart' : 'Yes, start', danger: run,
      body: [el('p', { className: 'hint', textContent: run
        ? `Stops ${c.name} (${c.image}) and starts it again. Whatever it serves is down for a few seconds.`
        : `${c.name} is ${c.state}: restarting starts it.` })],
    });
    if (!okd) return;
    dk.restarting.add(c.name);
    paintDocker();
    try {
      await api.docker.action(v.connId, 'restart', c.name, dk.sudo);
      toast(`Restarted ${c.name}`);
    } catch (err) { toast(`Restart ${c.name}: ${cleanErr(err)}`, true); }
    finally { dk.restarting.delete(c.name); }
    loadDocker();
  }
  async function dockTerm(kind, c) {
    let cmd;
    try { cmd = termCmd(kind, c.name, dk.sudo); } catch (e) { return toast(cleanErr(e), true); }
    const sess = newSession(); // before pickPanel, so it doesn't open an empty session of its own
    if (!sess) return;
    sess.title = `🐳 ${c.name}${kind === 'logs' ? ' · logs' : ''}`;
    sess.tabEl.querySelector('.ttitle').textContent = sess.title;
    pickPanel('term');
    await sess.t.run(cmd + '\r');
    sess.t.term.focus();
  }
  q('.dkReload').onclick = loadDocker;
  q('.dkFilter').oninput = paintDocker;
  q('.dkAll').onchange = paintDocker;
  q('.dkAuto').onchange = () => {
    clearInterval(dk.timer);
    const ms = Number(q('.dkAuto').value);
    dk.timer = ms ? setInterval(() => { if (v.panel === 'docker' && !root.hidden) loadDocker(); }, ms) : null;
  };

  // ---- Parallels tab (feature 'parallels', prlpanel.js): shown once the Mac says it has prlctl. Off: nothing is asked ----
  let prlHas = false, prlPanel;
  v.paintPrlNav = () => {
    q('.navitem[data-panel="prl"]').hidden = !featureOn('parallels') || !prlHas;
    if (!featureOn('parallels')) { prlPanel?.stop(); if (v.panel === 'prl') pickPanel('term'); }
    else if (!prlHas && v.connId && !s.local) v.findPrl(); // just switched on
  };
  v.findPrl = async () => {
    if (!featureOn('parallels')) return;
    prlHas = await api.parallels.has(v.connId).catch(() => false);
    if (prlHas) { prlRemember(s.id, true); q('.navitem[data-panel="prl"]').hidden = false; if (v.panel === 'prl') loadPrl(); } // reconnected with the tab open
  };
  function loadPrl() {
    if (!v.connId || !featureOn('parallels')) return;
    (prlPanel ||= initParallels(q('.panel.prl'), { hosts: () => [s], single: true })).load();
  }

  // ---- Screens tab (feature 'screens'): the server's GNU screen sessions. Each one is entered in its own terminal session ----
  const snOff = () => !featureOn('screens') || !!s.local;
  v.paintScreensNav = () => { q('.navitem[data-panel="screens"]').hidden = q('.tscreens').hidden = snOff(); };
  v.paintScreensNav();
  const sn = { list: [], busy: false, err: '' };
  // The terminal session that is inside this screen, if it is still there (not detached, shell still open).
  // A screen just created here is known by name until a list gives its pid.
  const snTab = c => sessions.find(x => x.screen && shellsById.has(x.t.id) && !x.t.leftScreen()
    && (x.screen.pid ? x.screen.pid === c.pid : x.screen.name === c.name));
  async function listScreens() {
    const list = await api.screens.list(v.connId);
    for (const c of list) { const x = snTab(c); if (x) x.screen = { pid: c.pid, name: c.name }; }
    return (sn.list = list);
  }
  async function loadScreens() {
    if (!v.connId || sn.busy) return;
    sn.busy = true;
    q('.snReload').disabled = true;
    q('.snTime').textContent = 'listing…';
    try {
      await listScreens();
      sn.err = '';
      q('.snTime').textContent = 'listed ' + new Date().toLocaleTimeString();
    } catch (err) {
      sn.list = []; sn.err = cleanErr(err);
      q('.snTime').textContent = '';
    } finally {
      sn.busy = false;
      q('.snReload').disabled = false;
    }
    paintScreens();
  }
  function paintScreens() {
    const n = sn.list.filter(c => c.state === 'attached').length;
    q('.snsum').textContent = sn.list.length ? `${sn.list.length} screen${sn.list.length > 1 ? 's' : ''} · ${n} attached` : '';
    q('.snmsg').textContent = sn.err || (sn.list.length ? '' : 'No screens on this server. A screen keeps its programs running after you disconnect: create one with ＋ New screen.');
    q('.snmsg').classList.toggle('dkerr', !!sn.err);
    q('.sntable').hidden = !sn.list.length;
    q('.snRows').replaceChildren(...sn.list.map(c => {
      const here = c.state === 'attached' && snTab(c), dead = c.state === 'dead';
      return el('tr', { className: dead ? 'dkoff' : '', title: `screen -r ${c.id}` },
        el('td', { className: 'pname' }, el('span', { className: 'dkdot ' + c.state }), el('b', { textContent: c.name }), el('span', { className: 'muted puser', textContent: `pid ${c.pid}` })),
        el('td', {}, { attached: 'Attached', detached: 'Detached', dead: 'Dead' }[c.state], here ? el('span', { className: 'badge snhere', textContent: 'open here', title: here.title }) : null),
        el('td', { className: 'mono', textContent: c.created || '—' }),
        el('td', { className: 'r dkact' }, ...(dead
          ? [iconBtn('Remove', `${c.name} ended unexpectedly: remove what is left of it (screen -wipe)`, () => snAction('wipe', c), 'sm')]
          : [iconBtn(here ? '›_ Go to' : '›_ Enter', here ? `Show the terminal session that is in ${c.name}` : `Enter ${c.name} in a new terminal session${c.state === 'attached' ? ' (whoever is in it stays connected)' : ''}`, () => enterScreen(c), 'sm'),
            c.state === 'attached' ? iconBtn('⏏ Detach', `Disconnect every terminal from ${c.name}. Its programs keep running.`, () => snAction('detach', c), 'sm') : null,
            iconBtn('✎ Rename', `Rename ${c.name}`, () => renameScreen(c), 'sm'),
            iconBtn('✕ End', `End ${c.name} and the programs in it`, () => endScreen(c), 'sm')].filter(Boolean))));
    }));
  }
  async function snAction(action, c, name) {
    try { await api.screens.action(v.connId, action, c.id, name); return true; }
    catch (err) { toast(`${c.name}: ${cleanErr(err)}`, true); return false; }
    finally { loadScreens(); }
  }
  // Type a screen command into a terminal session of its own, named after the screen.
  async function screenTerm(cmd, screen) {
    // Entering it again: use the session it was left from, if nothing was typed there since.
    const old = sessions.find(x => x.screen?.pid && x.screen.pid === screen.pid && shellsById.has(x.t.id) && x.t.backFromScreen());
    if (old) activateSession(old);
    const sess = old || newSession(); // before pickPanel, so it doesn't open an empty session of its own
    if (!sess) return;
    sess.screen = screen;
    setSessTitle(sess, `❐ ${screen.name}`);
    pickPanel('term');
    await sess.t.run(cmd + '\r');
    sess.t.term.focus();
  }
  const setSessTitle = (sess, title) => { sess.title = title; const e = sess.tabEl.querySelector('.ttitle'); if (e) e.textContent = title; };
  function enterScreen(c) {
    const sess = c.state === 'attached' && snTab(c);
    if (sess) { pickPanel('term'); return activateSession(sess); }
    let cmd;
    try { cmd = screenAttachCmd(c); } catch (e) { return toast(cleanErr(e), true); }
    return screenTerm(cmd, { pid: c.pid, name: c.name });
  }
  // Asks for a screen name; says what is wrong with it while typing. '' = cancelled.
  async function askScreenName({ title, ok, hint, value = '', taken }) {
    const okBtn = $('#actDlg .actOk'), msg = el('p', { className: 'hint snerr' });
    const inp = el('input', { value, placeholder: 'Screen name, e.g. backup', maxLength: 60, spellcheck: false,
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); okBtn.click(); } } }); // Enter would press Cancel, the form's first button
    const check = () => { const e = screenNameError(inp.value.trim(), taken); okBtn.disabled = !!e || inp.value.trim() === value; msg.textContent = inp.value.trim() ? e : ''; };
    inp.oninput = check;
    const done = ask({ title, ok, body: [el('p', { className: 'hint', textContent: hint }), inp, msg] });
    check();
    inp.focus(); inp.select();
    return (await done) ? inp.value.trim() : '';
  }
  async function newScreen() {
    if (!v.connId) return;
    let list;
    try { list = await listScreens(); } catch (err) { return toast(`${s.name}: ${cleanErr(err)}`, true); } // not installed, Windows…
    const name = await askScreenName({ title: 'New screen', ok: 'Create and enter', taken: list.map(c => c.name),
      hint: `Creates a screen on ${s.name} and enters it. Its programs keep running when you detach (Ctrl+A, then D), close the tab or disconnect.` });
    if (name) screenTerm(screenNewCmd(name), { name });
  }
  async function renameScreen(c) {
    const name = await askScreenName({ title: `Rename ${c.name}`, ok: 'Rename', value: c.name, hint: 'The programs in it are not affected.', taken: sn.list.filter(x => x !== c).map(x => x.name) });
    if (!name) return;
    const sess = snTab(c);
    if (await snAction('rename', c, name) && sess) { if (sess.title === `❐ ${c.name}`) setSessTitle(sess, `❐ ${name}`); }
  }
  async function endScreen(c) {
    if (await ask({ title: `Are you sure you want to end ${c.name}?`, ok: 'Yes, end it', danger: true,
      body: [el('p', { className: 'hint', textContent: 'Every program running in this screen is stopped. To leave it running, detach instead.' })] })) snAction('quit', c);
  }
  // Terminal tab → ❐ Screens ▾: switch between the screens without leaving the terminal.
  q('.tscreens').onclick = async () => {
    if (!v.connId) return;
    let list;
    try { list = (await listScreens()).filter(c => c.state !== 'dead'); } catch (err) { return toast(`${s.name}: ${cleanErr(err)}`, true); }
    const pick = await api.menu([
      ...list.map(c => ({ id: 's:' + c.id, label: `${c.name}  (${c.state === 'attached' ? (snTab(c) ? (snTab(c) === active ? 'current' : 'open here') : 'attached elsewhere') : 'detached'})` })),
      ...(list.length ? [{ sep: true }] : []),
      { id: 'new', label: 'New screen…' },
      { id: 'manage', label: 'Manage screens…' },
    ]);
    if (pick === 'new') newScreen();
    else if (pick === 'manage') pickPanel('screens');
    else if (pick) enterScreen(list.find(c => 's:' + c.id === pick));
  };
  q('.snNew').onclick = newScreen;
  q('.snReload').onclick = loadScreens;

  v.onShow = () => { requestAnimationFrame(syncHist); if (v.panel === 'term') active?.t.term.focus(); };
  v.disconnected = msg => {
    v.connId = null;
    sniffPanel?.head(); // what was captured stays until the tab closes or reconnects
    stopTail();
    setStatus('DISCONNECTED — click to reconnect', 'err');
    v.failed = true;
    paintReconnect();
    if (msg) toast(`${s.name}: ${msg}`, true);
  };
  v.dispose = () => {
    api.hist.destroy(s.id);
    if (histWinPanels.has(s.id)) { histWinPanels.delete(s.id); api.chist.close(s.id); } // its undocked History window
    alertState.delete(s.id);
    clearInterval(statsTimer);
    clearInterval(invTimer);
    clearInterval(dk.timer);
    prlPanel?.stop();
    sniffPanel?.dispose();
    stopTail();
    sideTerm?.dispose();
    for (const x of [...sessions]) closeSession(x);
    if (v.connId) api.ssh.disconnect(v.connId);
    v.connId = null;
    root.remove();
    tabEl.remove();
  };
  q('.status').onclick = () => { if (!v.connId) reconnect(s.id); };

  // ---- mute button (top row) + Info window (right side): Info tab and Connection settings tab ----
  if (s.local) { q('.smute').hidden = q('.sinfobtn').hidden = true; }
  v.paintMute = () => { paintMuteBtn(q('.smute'), isMuted(s.id), s.name); if (v.info?.open) paintInfo(); };
  q('.smute').onclick = () => setMute([s.id], !isMuted(s.id));
  v.info = { open: false, tab: 'info' };
  async function paintInfo() {
    const box = q('.sinfo');
    box.hidden = !v.info.open;
    q('.sinfobtn').classList.toggle('on', v.info.open);
    if (!v.info.open) return;
    const cur = servers.find(x => x.id === s.id) || s;
    const tabs = el('div', { className: 'sitabs' }, ...[['info', 'Info'], ['conn', 'Connection settings']].map(([k, l]) =>
      el('button', { type: 'button', className: v.info.tab === k ? 'on' : '', textContent: l, onclick: () => { v.info.tab = k; paintInfo(); } })));
    const head = el('div', { className: 'sphead' }, el('b', { textContent: cur.name, title: cur.name }), inheritedTag(cur), el('span', { className: 'grow' }),
      iconBtn('×', 'Close', () => { v.info.open = false; paintInfo(); }));
    const body = v.info.tab === 'info' ? (await detailsTable(cur)).table : connSettings(cur);
    if (!v.info.open) return;
    box.replaceChildren(head, tabs, body);
  }
  // Every connection setting of this server, plus the notification mute. Editing the connection uses the Edit dialog.
  function connSettings(cur) {
    const alerts = Object.entries(cur.alerts || {}).filter(([, a]) => a.on).map(([k, a]) => `${METRIC_NAME[k]} > ${a.threshold}%`).join(', ');
    const auth = cur.userId ? `Saved user: ${cur.userLabel}` : cur.keyPath ? `Key file ${cur.keyPath}` : cur.hasPassword ? 'Saved password' : 'SSH agent / ask when connecting';
    const mute = el('input', { type: 'checkbox', checked: isMuted(cur.id), onchange: e => setMute([cur.id], e.target.checked) });
    return el('div', { className: 'dpanel' },
      dSec('Connection', dField('Type', typeOf(cur).toUpperCase()), dField('Host', cur.host), dField('Port', cur.port),
        typeOf(cur) === 'rdp' ? dField('SSH port', cur.sshPort || 22) : null, dField('User', cur.username), dField('Domain', cur.domain), dField('Login', auth)),
      dSec('Organization', dField('Group', groupText(cur)), dField('Environment', envById(envOfServer(cur))?.name), dField('Tags', tagsOf(cur).join(', '))),
      dSec('Monitoring', dField('Keep alive', cur.noProbe ? 'Off for this server' : 'On: checked in the background (see Settings)'), dField('Alerts', alerts || 'None')),
      dSec('Notifications', el('label', { className: 'row dmute' }, mute, ' Mute notifications for this server'),
        el('small', { className: 'muted dmutenote', textContent: 'Muted: no popups for availability changes or metric alerts. Also set from the page header, the right-click menus, groups and environments.' })),
      el('div', { className: 'spacts' },
        el('button', { type: 'button', className: 'sm primary', textContent: '✎ Edit connection…', onclick: () => editServer(cur) }),
        el('button', { type: 'button', className: 'sm', textContent: 'Keep alive settings', onclick: async () => { await openSettings(); settingsTab('avail'); } })));
  }
  q('.sinfobtn').onclick = () => { v.info.open = !v.info.open; paintInfo(); };
  v.openInfo = tab => { v.info = { open: true, tab: tab || 'info' }; paintInfo(); };
  v.paintMute();

  // ---- History: the Log Console filtered to this server, docked under the page (or in its own window) ----
  const hd = q('.histdock'), hnav = q('.histnav');
  let histDrag = false;
  v.hist = { open: false, undocked: false };
  const histMeta = () => ({ name: s.name, host: s.host });
  function syncHist() { // the docked page is a native view laid over .histdock, so tell main where that box is
    const r = hd.getBoundingClientRect();
    const show = v.hist.open && !v.hist.undocked && !v.frame && !root.hidden && r.width > 0 && !histDrag; // hidden while dragging: a native view would swallow the mouse
    api.hist.bounds(s.id, show ? { x: r.left, y: r.top, width: r.width, height: r.height } : null, histMeta());
  }
  const grip = q('.histgrip');
  try { const hh = Number(localStorage.getItem('histH')); if (hh) hd.style.height = `${hh}px`; } catch { /* default */ }
  grip.onmousedown = e => { // drag the strip above the panel: up = taller
    e.preventDefault();
    histDrag = true; syncHist();
    const y0 = e.clientY, h0 = hd.getBoundingClientRect().height, max = root.getBoundingClientRect().height - 160;
    const move = ev => { hd.style.height = `${Math.round(Math.min(max, Math.max(100, h0 + y0 - ev.clientY)))}px`; };
    const up = () => {
      histDrag = false; syncHist();
      hd.ownerDocument.removeEventListener('mousemove', move); hd.ownerDocument.removeEventListener('mouseup', up); document.body.classList.remove('vresizing');
      try { localStorage.setItem('histH', parseInt(hd.style.height, 10)); } catch { /* not remembered */ }
    };
    document.body.classList.add('vresizing');
    hd.ownerDocument.addEventListener('mousemove', move); hd.ownerDocument.addEventListener('mouseup', up);
  };
  function paintHist() {
    hd.hidden = grip.hidden = !(v.hist.open && !v.hist.undocked);
    hnav.classList.toggle('active', v.hist.open);
    requestAnimationFrame(syncHist);
  }
  hnav.onclick = () => {
    v.hist.open = !v.hist.open;
    if (!v.hist.open) { v.hist.undocked = false; api.hist.closeWin(s.id); }
    else if (v.frame) return v.histOp('undock'); // no docked view outside the main window
    paintHist();
  };
  new ResizeObserver(syncHist).observe(hd);
  new ResizeObserver(() => requestAnimationFrame(syncHist)).observe(q('.srvbody'));
  v.histOp = op => { // from the History page itself: 'dock' | 'undock' | 'close'
    if (op === 'undock') { v.hist.undocked = true; api.hist.undock(s.id, histMeta()); }
    else if (op === 'dock') { v.hist.undocked = false; api.hist.closeWin(s.id); }
    else { v.hist.open = false; v.hist.undocked = false; api.hist.closeWin(s.id); }
    paintHist();
  };
  v.syncHist = syncHist;

  pickPanel(s.local ? 'term' : defaultPanel());
  show(s.id, true);
  try {
    v.connId = await (prlTake(s.id) || api.ssh.connect(s.id));
  } catch (e) {
    setStatus('FAILED — click to retry', 'err');
    v.failed = true;
    paintReconnect();
    toast(`${s.name}: ${cleanErr(e)}`, true);
    return;
  }
  if (!views.has(s.id)) return api.ssh.disconnect(v.connId); // tab closed while connecting
  setStatus('● CONNECTED', 'on');
  if (!s.local) runOnConnect();
  if (!s.local) v.findPrl();
  if (!s.local && featureOn('apps') && api.apps) api.apps.connectLogs(v.connId, s.id).then(v.addAppLogs || (() => {})).catch(() => {}); // ponytail: auto-tailed app logs
  if (!s.local) for (const ms of [3000, 10000]) setTimeout(() => { if (views.has(s.id)) paintSys(); }, ms); // OS detection finishes in the background
  pickPanel(v.panel);
  if (!s.local && invStart() === 'connect') loadAllInv(); // Settings → Inventory → Start sampling: when connecting
  if (s.local) v.pollMetrics = () => {}; // no metrics without SSH
  v.pollMetrics();
}

// Poll metrics for the server page on screen, plus background servers that have an alert switched on.
setInterval(() => {
  for (const v of views.values()) if (v.connId && (!v.root.hidden || v.hasAlerts?.())) v.pollMetrics();
}, 5000);

loadAcct().then(refreshServers).then(() => {
  bcastRestore();
  if (!restoreTabsOn()) return pruneTabGroups();
  let ids = [];
  try { ids = JSON.parse(localStorage.getItem('openTabs')) || []; } catch { /* nothing to reopen */ }
  for (const sid of ids) {
    const s = sid === LOCAL ? LOCAL_SERVER : servers.find(x => x.id === sid);
    if (s) openServer(s, { place: false });
  }
  pruneTabGroups();
  show('home');
});

// ================= foldable side menus (one state for all menus) =================
// Settings → Main menu. Auto hide folds the menu once the pointer has been away from it; pointing at it opens it again.
const MENU_ITEMS = ['navFav', 'navEnvs', 'navDeploy', 'navScripts', 'navVcenter'];
const menuPref = k => { try { return localStorage.getItem(k); } catch { return null; } };
const menuHidden = () => { try { return JSON.parse(menuPref('menuHidden')) || []; } catch { return []; } };
const menuAutoOn = () => menuPref('menuAuto') === 'on';
const menuAutoSec = () => Math.min(3600, Math.max(1, Math.floor(+menuPref('menuAutoSec')) || 10));
let autoFolded = false, idleT; // autoFolded: only a menu that auto hide folded opens on hover
function armAutoHide() {
  clearTimeout(idleT);
  if (menuAutoOn()) idleT = setTimeout(() => {
    if (document.body.classList.contains('folded')) return;
    autoFolded = true; document.body.classList.add('folded'); // not saved: the remembered state is the user's own
  }, menuAutoSec() * 1000);
}
function applyMenu() {
  const off = menuHidden();
  for (const id of MENU_ITEMS) $('#' + id).classList.toggle('menuoff', off.includes(id));
  if (autoFolded && !menuAutoOn()) { autoFolded = false; document.body.classList.remove('folded'); }
  armAutoHide();
}
onDocs('pointerover', e => {
  if (!e.target.closest?.('.side')) return;
  clearTimeout(idleT);
  if (autoFolded) { autoFolded = false; document.body.classList.remove('folded'); }
});
onDocs('pointerout', e => {
  const side = e.target.closest?.('.side');
  if (side && !side.contains(e.relatedTarget)) armAutoHide();
});
const setFolded = on => {
  autoFolded = false;
  document.body.classList.toggle('folded', on);
  try { localStorage.setItem('sideFolded', on ? '1' : ''); } catch { /* storage unavailable: just don't remember */ }
};
setFolded(menuPref('menuStart') ? menuPref('menuStart') === 'folded' : menuPref('sideFolded') === '1'); // no choice yet: as last left
autoFolded = menuAutoOn() && document.body.classList.contains('folded');
applyMenu();
// Resizable side menus: drag the right edge (the .side::after strip); one width for all menus.
const setSideW = w => document.body.style.setProperty('--side-w', Math.min(480, Math.max(160, w)) + 'px');
try { const w = +localStorage.getItem('sideW'); if (w) setSideW(w); } catch { /* default width */ }
onDocs('pointerdown', e => {
  const side = e.target;
  if (!side.classList?.contains('side') || document.body.classList.contains('folded')) return;
  const { left, right } = side.getBoundingClientRect();
  if (e.clientX < right - 4) return; // a click inside the menu, not on the edge strip
  e.preventDefault();
  document.body.classList.add('resizing');
  const move = ev => setSideW(ev.clientX - left);
  const win = e.view;
  win.addEventListener('pointermove', move);
  win.addEventListener('pointerup', () => {
    win.removeEventListener('pointermove', move);
    document.body.classList.remove('resizing');
    try { localStorage.setItem('sideW', parseInt(document.body.style.getPropertyValue('--side-w'))); } catch { /* not remembered */ }
  }, { once: true });
});
onDocs('click', e => {
  if (e.target.closest('.fold')) setFolded(!document.body.classList.contains('folded'));
});

// ================= footer: quick toggles =================
$('#ftMenu').onclick = () => setFolded(!document.body.classList.contains('folded'));

// ================= side menu sections: click a heading to fold it =================
{
  let shut = [];
  try { shut = JSON.parse(localStorage.getItem('navShut')) || []; } catch { /* all open */ }
  for (const h of document.querySelectorAll('h6.navsec')) {
    const grp = document.querySelector(`.navgrp[data-grp="${h.dataset.sec}"]`);
    const paint = () => { grp.classList.toggle('closed', shut.includes(h.dataset.sec)); h.classList.toggle('closed', shut.includes(h.dataset.sec)); };
    h.onclick = () => {
      shut = shut.includes(h.dataset.sec) ? shut.filter(x => x !== h.dataset.sec) : [...shut, h.dataset.sec];
      try { localStorage.setItem('navShut', JSON.stringify(shut)); } catch { /* not remembered */ }
      paint();
    };
    paint();
  }
}

// ================= Environments page: environments → groups → servers =================
// Delete warning: what goes and what stays, one fact per line.
function confirmDeleteEnv(e) {
  const nGroups = [...new Set([...savedGroups, ...servers.map(s => s.group).filter(Boolean)])].filter(g => envOfGroup(g) === e.id).length;
  const nServers = servers.filter(s => envOfServer(s) === e.id).length;
  const line = (k, v, cls = '') => el('div', { className: 'delrow ' + cls }, el('span', { textContent: k }), el('b', { textContent: v }));
  return ask({ title: `Delete environment "${e.name}"?`, danger: true, ok: 'Delete environment', body: [
    el('div', { className: 'delbox' },
      line('Groups', String(nGroups)), line('Servers', String(nServers)), line('Parameters', String(Object.keys(e.vars || {}).length), 'gone')),
    el('p', { className: 'hint', textContent: `The environment and its parameters are deleted. Its groups and servers move to "${envById('local')?.name}". No servers are deleted.` }),
  ] });
}
async function deleteEnv(e) {
  if (!await confirmDeleteEnv(e)) return;
  try { await api.envs.delete(e.id); toast(`Environment ${e.name} deleted`); await refreshServers(); } catch (err) { toast(cleanErr(err), true); }
}
async function moveGroup(g, envId, parent = '') { // its subgroups and servers go with it
  try { await api.groups.save(g, g, groupColors[g] || '', envId, parent); toast(`Group ${g} moved to ${parent || envById(envId)?.name}`); await refreshServers(); } catch (err) { toast(cleanErr(err), true); }
}
// Environments page state: cards start folded; groups inside start open.
// (iconBtn stops the click, so header buttons don't also fold the card.)
// Column widths of the Environments page: null = automatic (fits the names, the servers get the rest), else the share of the row (0-1) set by dragging a separator,
// so the columns grow and shrink with the window. Values over 1 are px saved by older versions.
const envColW = (() => { try { const w = JSON.parse(localStorage.getItem('envColW')); return Array.isArray(w) ? w : [null, null]; } catch { return [null, null]; } })();
const envColsTpl = () => {
  const full = $('#envsList').clientWidth || 1000;
  envColW.forEach((w, i) => { if (w > 1) envColW[i] = Math.min(0.4, w / full); });
  return [...envColW.slice(0, 2).map(w => (w ? `minmax(120px, ${(w * 100).toFixed(2)}%)` : 'fit-content(30%)')), 'minmax(0, 1fr)'].join(' ');
};
function envColResize(ev, i) {
  ev.preventDefault(); ev.stopPropagation();
  const wrap = ev.target.closest('.envcols'), x0 = ev.clientX, w0 = ev.target.parentElement.getBoundingClientRect().width;
  const save = () => { try { localStorage.setItem('envColW', JSON.stringify(envColW)); } catch { /* not remembered */ } };
  const move = m => { envColW[i] = Math.min(0.4, Math.max(120, w0 + m.clientX - x0) / wrap.clientWidth); wrap.style.gridTemplateColumns = envColsTpl(); };
  const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('resizing'); save(); };
  document.body.classList.add('resizing');
  document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
}
const envUi = { selEnv: null, selGroup: null, q: '', sort: '', view: (() => { try { return localStorage.getItem('envSrvView') === 'grid' ? 'grid' : 'list'; } catch { return 'list'; } })() };
// Which server fields the page shows, per view (the name always). List: key, title, column width, what to show.
// Grid: key, title and the cell's place in serverRow.
const ENV_LIST_FIELDS = [
  ['host', 'Address', 'minmax(95px, 1.1fr)', s => [s.host]],
  ['user', 'User', 'minmax(60px, .8fr)', s => [s.username || '—'], s => (s.userLabel ? `Saved user: ${s.userLabel}` : s.username)],
  ['type', 'Type', '48px', s => [typeOf(s).toUpperCase()]],
  ['os', 'OS', 'minmax(60px, .7fr)', s => [osKey(s) === 'unknown' ? '—' : OS_TAG[osKey(s)] || osKey(s)], s => s.osInfo],
  ['tags', 'Tags', 'minmax(60px, 1fr)', s => tagsOf(s).map(t => el('span', { className: 'tag', textContent: t })), s => tagsOf(s).join(', ')],
  ['details', 'Details', 'minmax(0, 1.8fr)', s => [s.details || '']],
  ['seen', 'Last seen', 'minmax(70px, .8fr)', s => [ago(s.lastSeen)]],
];
const ENV_GRID_FIELDS = [['state', 'State', 0], ['type', 'Type', 2], ['conn', 'Connection', 3], ['tags', 'Tags', 4], ['details', 'Details', 5], ['alerts', 'Alerts', 6], ['seen', 'Last seen', 7], ['actions', 'Actions', 8]];
const envFields = fieldPicker({ id: 'envFieldsPop', key: 'envFields', button: '#envFieldsBtn', view: () => envUi.view, changed: () => renderEnvPage(), views: {
  list: { title: 'Fields in the list', fields: ENV_LIST_FIELDS, def: ['host', 'details'] },
  grid: { title: 'Fields in the grid', fields: ENV_GRID_FIELDS, def: ENV_GRID_FIELDS.map(f => f[0]) },
} });
function renderEnvPage() {
  $('#envsBadge').textContent = `${envs.list.length}`;
  const allGroups = groupTree([...new Set([...savedGroups, ...servers.map(s => s.group).filter(Boolean)])], envs.parents);
  const q = envUi.q;
  const has = (...v) => v.some(x => String(x || '').toLowerCase().includes(q));
  const srvMatch = s => has(s.name, s.host, groupText(s), s.details, ...tagsOf(s));
  const info = e => {
    const names = allGroups.filter(g => envOfGroup(g) === e.id);
    return { e, names, loose: servers.filter(s => !s.group && envOfServer(s) === e.id), total: servers.filter(s => envOfServer(s) === e.id).length };
  };
  let rows = envs.list.map(info);
  if (q) rows = rows.filter(r => has(r.e.name, r.e.description) || r.names.some(g => has(g)) || servers.some(s => envOfServer(s) === r.e.id && srvMatch(s)));
  const by = { name: (a, b) => a.e.name.localeCompare(b.e.name), servers: (a, b) => b.total - a.total || a.e.name.localeCompare(b.e.name), groups: (a, b) => b.names.length - a.names.length || a.e.name.localeCompare(b.e.name) }[envUi.sort];
  if (by) rows.sort(by);
  // Option C: three cascading columns — environments, the groups of the selected one, the servers of the selected group.
  const wipe = () => document.querySelectorAll('#envsList .over').forEach(x => x.classList.remove('over'));
  const drag = (row, item, title) => { dragSrc(row, item, title); const end = row.ondragend; row.ondragend = ev => { end(ev); wipe(); }; };
  const acts = (...b) => el('span', { className: 'iacts' }, ...b);
  const item = (cls, kids, onclick, title) => el('div', { className: 'it ' + cls, title: title || '', onclick }, ...kids);
  if (!rows.length) { $('#envsList').replaceChildren(el('p', { className: 'empty', textContent: 'No environment matches.' })); return; }
  if (!rows.some(r => r.e.id === envUi.selEnv)) envUi.selEnv = rows[0].e.id;
  const cur = rows.find(r => r.e.id === envUi.selEnv), e = cur.e;
  const groupNames = cur.names.filter(g => !q || has(...under(g)) || has(e.name) || membersOf(g).some(srvMatch));
  const UNG = '\u0000';
  const inGroup = g => servers.filter(x => envOfServer(x) === e.id && (g === UNG ? !x.group : under(g).includes(x.group))); // with its subgroups' servers
  const showUng = cur.loose.length > 0;
  if (envUi.selGroup !== UNG ? !groupNames.includes(envUi.selGroup) : !showUng) envUi.selGroup = groupNames[0] ?? (showUng ? UNG : null);
  const g = envUi.selGroup;

  const col1 = rows.map(({ e: x, names, total }) => {
    const row = item('envit' + (x.id === e.id ? ' on' : ''), [
      el('span', { className: 'dot', style: `background:${x.color || 'var(--muted)'}` }),
      el('span', { className: 'g', textContent: `${envIcon(x)} ${x.name}` }),
      el('small', { className: 'cnt', textContent: String(names.length) }),
      el('span', { className: 'chev', textContent: '›' }),
      acts(muteBtn(idsOfEnv(x.id), `all servers in ${x.name}`),
        iconBtn('✎', 'Edit environment (name, description, color, parameters)', () => editEnv(x.id)),
        ...(!x.builtin ? [iconBtn('🗑', 'Delete environment', () => deleteEnv(x), 'icon danger')] : []))],
      () => { envUi.selEnv = x.id; envUi.selGroup = null; renderEnvPage(); }, `${x.name}: ${names.length} groups · ${total} servers`);
    dropZone(row, x.id, null); // drop a group (or a server) here to move it to this environment
    row.oncontextmenu = ev => { ev.preventDefault(); envMenu(x); };
    return row;
  });
  const col2 = groupNames.map(n => {
    const row = item('grpit' + (n === g ? ' on' : ''), [
      el('span', { className: 'gico', textContent: '▣' }),
      el('span', { className: 'g', textContent: n }),
      el('small', { className: 'cnt', textContent: String(inGroup(n).length) }),
      el('span', { className: 'chev', textContent: '›' }),
      acts(muteBtn(idsOfGroup(n), `all servers in ${n}`), iconBtn('✎', `Edit group ${n}`, () => editGroup(n)), iconBtn('🗑', `Delete group ${n}`, () => deleteGroup(n), 'icon danger'))],
      () => { envUi.selGroup = n; renderEnvPage(); }, e.id === 'team' ? n : `${[...above(n), n].join(' › ')}: drag onto a group or an environment to move this group`);
    if (above(n).length) row.style.paddingLeft = `${8 + above(n).length * 18}px`;
    tintGroup(row, n);
    if (e.id !== 'team') drag(row, { grp: n, env: e.id });
    dropZone(row, e.id, n); // drop a server or a group here to put it in this group
    row.oncontextmenu = ev => { ev.preventDefault(); navGroupMenu(n, inGroup(n), true); };
    return row;
  });
  if (showUng) {
    const row = item('grpit muted' + (g === UNG ? ' on' : ''), [el('span', { className: 'gico', textContent: '▢' }), el('span', { className: 'g', textContent: 'Ungrouped' }),
      el('small', { className: 'cnt', textContent: String(cur.loose.length) }), el('span', { className: 'chev', textContent: '›' })], () => { envUi.selGroup = UNG; renderEnvPage(); });
    dropZone(row, e.id, '');
    col2.push(row);
  }
  const list = arrangeServers((g == null ? [] : inGroup(g)).filter(x => !q || has(e.name) || has(g) || srvMatch(x)).sort(byStarName));
  const gname = g === UNG ? 'Ungrouped' : g;
  const grid = envUi.view === 'grid';
  const shown = ENV_LIST_FIELDS.filter(f => envFields.has('list', f[0])), cells = [1, ...ENV_GRID_FIELDS.filter(f => envFields.has('grid', f[0])).map(f => f[2])].sort((a, b) => a - b);
  const tpl = ['8px', 'minmax(76px, 1.4fr)', ...shown.map(f => f[2])].join(' ');
  const col3 = !list.length ? [el('p', { className: 'muted pad', textContent: g == null ? 'Select a group.' : 'No servers.' })]
    : grid ? [el('div', { className: 'gridwrap' }, el('table', { className: 'grid envsrvtbl' },
      el('thead', {}, el('tr', {}, ...['State', 'Server', 'Type', 'Connection', 'Tags', 'Details', 'Alerts', 'Last seen', 'Actions'].filter((_, i) => cells.includes(i)).map(h => el('th', { className: h === 'State' ? 'state' : h === 'Actions' ? 'r' : '', textContent: h })))),
      el('tbody', {}, ...list.map(x => { const tr = serverRow(x); tr.onclick = null; tr.replaceChildren(...[...tr.children].filter((_, i) => cells.includes(i))); return tr; }))))]
    : [el('div', { className: 'fldhd', style: `grid-template-columns: ${tpl}` }, el('span'), ...['Server', ...shown.map(f => f[1])].map(t => el('span', { textContent: t }))), ...list.map(x => {
      const row = item('srvit', [avMark(x.id, 'server'), el('span', { className: 'g', textContent: x.name }),
        ...shown.map(([k, , , show, tip]) => { const kids = show(x); return el('small', { className: 'fld' + (k === 'host' ? ' mono' : ''), title: (tip ? tip(x) : kids[0]) || '' }, ...kids); }),
        acts(muteBtn([x.id], x.name), iconBtn('✎', canEdit(x) ? 'Edit' : 'Your login for this team server', () => editServer(x)),
          iconBtn('▶', 'Connect', () => connectServer(x)))], null, `${x.name} (${x.host}): double-click to connect`);
      row.ondblclick = () => (views.has(x.id) ? show(x.id) : openInBackground(x));
      drag(row, { srv: x });
      serverDrop(row, x);
      row.style.gridTemplateColumns = tpl;
      return row;
    })];
  const fieldsBtn = tiBtn('columns', 'Choose the fields to show', () => {});
  fieldsBtn.id = 'envFieldsBtn';
  fieldsBtn.popoverTargetElement = envFields.pop;
  const viewBtn = (k, label, title) => el('button', { type: 'button', className: 'icon' + (envUi.view === k ? ' on' : ''), textContent: label, title,
    onclick: () => { envUi.view = k; try { localStorage.setItem('envSrvView', k); } catch { /* not remembered */ } renderEnvPage(); } });
  const hd = (text, ...btns) => el('div', { className: 'hd' }, el('span', { textContent: text }), el('span', { className: 'ab' }, ...btns));
  const sep = i => el('div', { className: 'sep', title: 'Drag to resize · double-click for automatic width', onmousedown: ev => envColResize(ev, i),
    ondblclick: ev => { envColW[i] = null; ev.target.closest('.envcols').style.gridTemplateColumns = envColsTpl(); try { localStorage.setItem('envColW', JSON.stringify(envColW)); } catch { /* ignore */ } } });
  const body = (key, kids) => { const b = el('div', { className: 'colbody' }, ...kids); b.dataset.key = key; return b; }; // scrolls on its own
  const wrap = el('div', { className: 'envcols' },
    el('div', { className: 'col' }, hd('Environments', iconBtn('＋', 'New environment', () => editEnv(null))), body('envs', col1), sep(0)),
    el('div', { className: 'col' }, hd('Groups', ...(e.id === 'team' ? [] : [addGroupBtn(`Add a group to ${e.name}`, () => editGroup('', e.id))])), body(`groups ${e.id}`, col2), sep(1)),
    el('div', { className: 'col' }, hd(g == null ? 'Servers' : `Servers in ${gname}`, fieldsBtn, viewBtn('list', '☰', 'List'), viewBtn('grid', '▦', 'Grid with all the details')), body(`servers ${e.id} ${g}`, col3)));
  wrap.style.gridTemplateColumns = envColsTpl();
  const was = new Map([...document.querySelectorAll('#envsList .colbody')].map(b => [b.dataset.key, b.scrollTop]));
  $('#envsList').replaceChildren(wrap);
  for (const b of wrap.querySelectorAll('.colbody')) b.scrollTop = was.get(b.dataset.key) || 0; // a click redraws: stay where you were
}
// Row action buttons sit just right of the row's end (after its › arrow), over the next column, with a solid
// background so the text under them doesn't show through. They stay while the mouse is anywhere in the row.
// Placed on the window (position: fixed), since the columns scroll and would cut them.
$('#envsList').addEventListener('mouseover', ev => {
  const row = ev.target.closest?.('.it'), bar = row?.querySelector('.iacts');
  if (!bar) return;
  const r = row.getBoundingClientRect(), box = row.closest('.envcols').getBoundingClientRect();
  const w = bar.offsetWidth || bar.children.length * 26 + 6;
  bar.style.left = Math.max(r.left + 4, Math.min(r.right + 4, box.right - w - 6)) + 'px';
  bar.style.top = r.top + 3 + 'px';
});
$('#envsQ').oninput = e => { envUi.q = e.target.value.trim().toLowerCase(); renderEnvPage(); };
$('#envsSort').onchange = e => { envUi.sort = e.target.value; renderEnvPage(); };
$('#envsNew').onclick = () => editEnv(null);
$('#envsYaml').onclick = () => envFromYaml();
// New environment from a cluster YAML: link or file -> which saved user logs in -> preview (the cluster name can be changed) -> create.
async function envFromYaml() {
  const enterOk = e => { if (e.key === 'Enter') { e.preventDefault(); $('#actDlg .actOk').click(); } }; // the form's first button is Cancel
  const src = el('input', { className: 'mono', placeholder: 'https://…/vast100.yaml  or  /path/vast100.yaml', spellcheck: false, onkeydown: enterOk });
  const pick = el('button', { type: 'button', textContent: 'Choose file…', onclick: async () => { const p = await api.envs.yamlPick(); if (p) src.value = p; } });
  let plan = null;
  while (!plan) { // a bad link or file: say why and ask again, keeping what was typed
    if (!(await ask({ title: 'New environment from a cluster YAML', ok: 'Read file', body: ['Link to the file, or a file on this computer:', el('div', { className: 'yamlsrc' }, src, pick)] }))) return;
    try { plan = await api.envs.yamlRead(src.value); } catch (e) { toast(cleanErr(e), true); }
  }
  if (plan.exists) return toast(`An environment named "${plan.env}" already exists`, true);
  // Deleting an environment keeps its servers (in Local), so a second import finds the group still in use: clear it here.
  const used = () => servers.some(s => s.group === plan.env);
  if (used()) { await deleteGroup(plan.env, `The new servers go into a group named "${plan.env}", and it still has servers from before.`); if (used()) return; }
  const pickUser = el('select', {}, el('option', { value: '', textContent: 'No, set the login later' }), ...users.map(x => el('option', { value: x.id, textContent: userText(x) })));
  if (users.length && !(await ask({ title: 'Use an existing user?', ok: 'Continue', body: [`All the servers of ${plan.env} will log in with it:`, el('div', { className: 'yamlsrc' }, pickUser)] }))) return;
  const cluster = el('input', { className: 'mono', value: plan.cluster, spellcheck: false, onkeydown: enterOk });
  const nameOf = n => cluster.value.trim() + n.suffix;
  const hostOf = n => n.host || cluster.value.replace(/[^a-z0-9.-]+/gi, '-').replace(/^[.-]+|[.-]+$/g, ''); // the cluster itself: its name
  const rows = el('tbody');
  const paint = () => rows.replaceChildren(...plan.nodes.map(n => el('tr', {}, el('td', {}, el('b', { textContent: nameOf(n) })), el('td', { className: 'mono', textContent: hostOf(n) }), el('td', { className: 'muted', textContent: n.details }))));
  cluster.oninput = paint;
  paint();
  const u = users.find(x => x.id === pickUser.value);
  if (!(await ask({ title: `Create environment ${plan.env}?`, ok: `Create ${plan.nodes.length} server${plan.nodes.length > 1 ? 's' : ''}`, body: [
    el('label', { className: 'yamlname' }, 'Cluster name (start of every server name)', cluster),
    el('div', { className: 'yamlrows' }, el('table', { className: 'grid' }, rows)),
    el('p', { className: 'hint', textContent: u ? `Login: saved user "${u.label}"${u.hasPassword || u.keyPath ? '' : ' (it has no password or key yet)'}.` : 'Login: none yet. Set it in each server, or select them all and edit.' }),
    plan.skipped.length ? el('p', { className: 'hint yamlskip', textContent: `Skipped: ${plan.skipped.join(', ')}` }) : '',
  ].filter(Boolean) }))) return;
  try {
    const id = await api.envs.yamlImport({ env: plan.env, color: freeColor(), userId: pickUser.value, servers: plan.nodes.map(n => ({ name: nameOf(n), host: hostOf(n), details: n.details })) });
    await refreshServers();
    homeMode = 'all';
    setEnv(id); // show the new servers
    toast(`Created ${plan.env} with ${plan.nodes.length} servers`);
  } catch (e) { toast(cleanErr(e), true); }
}
$('#envsNewGroup').onclick = () => editGroup('', envUi.selEnv && envUi.selEnv !== 'team' ? envUi.selEnv : '');

// ================= footer: account (left) =================
function paintAcct() {
  const a = acctInfo, box = $('#ftAcct');
  if (!box) return;
  if (!a.signedIn) {
    box.replaceChildren(el('button', { title: 'Account: sign in or sign up (opens Settings → Account)', textContent: '👤 Sign in / Sign up',
      onclick: async () => { await openSettings(); settingsTab('account'); } })); // sign in / up lives in Settings → Account
    return;
  }
  box.replaceChildren(el('span', { className: 'ftuser', title: `${a.email} — click for account settings`, onclick: async () => { await openSettings(); settingsTab('account'); }, textContent: `👤 ${a.name || (a.email || '').split('@')[0]}` }),
    el('button', { title: 'Account settings: sign out or change settings', textContent: '⎋',
      onclick: async () => { await openSettings(); settingsTab('account'); } }));
}
paintAcct();

// ================= feature flags (hidden Settings tab: click "Notifications" 10 times) =================
// Add a feature: put it here and tag its element data-feature="<id>"; off = hidden. Default is `on`.
const FEATURES = [
  { id: 'envs', label: 'Environments page', desc: 'Side menu → Environments: manage environments, groups and servers.', on: true },
  { id: 'docker', label: 'Docker', desc: 'Server page → Docker: the server\'s containers, their CPU / memory, logs and a shell.', on: false },
  { id: 'parallels', label: 'Parallels Desktop', desc: 'Plugins → Parallels Desktop: manage virtual machines on your Macs (server page and side menu).', on: false },
  { id: 'screens', label: 'Screens', desc: 'Server page → Screens: list, create, enter, rename and end GNU screen sessions.', on: false },
  { id: 'sniffer', label: 'Sniffer', desc: 'Server page → Sniffer: capture network packets with the server\'s tcpdump, live.', on: false },
  { id: 'apps', label: 'Applications', desc: 'Define applications, bind to servers, health checks, app logs & alerts', on: false },
  { id: 'vcenter', label: 'vCenter', desc: 'Side menu → vCenter: virtual machines, clones, snapshots and tasks.', on: false },
];
const PLUGINS = ['vcenter', 'parallels', 'docker', 'screens', 'sniffer', 'apps']; // listed in the app menu (main.js PLUGINS)
const flagState = () => { try { return JSON.parse(localStorage.getItem('featureFlags')) || {}; } catch { return {}; } };
// The EranTerm dev account sees the Feature Flags tab and gets every feature on by default (its own ticks still win).
const DEV_ACCOUNT = 'eranterm@gmail.com';
const isDevAcct = () => acctInfo.signedIn && (acctInfo.email || '').toLowerCase() === DEV_ACCOUNT;
// Plugins are off until ticked, for everyone. A tick lives in localStorage (userData), which upgrades keep.
const featureOn = id => flagState()[id] ?? (!PLUGINS.includes(id) && (isDevAcct() || (FEATURES.find(f => f.id === id)?.on ?? false)));
function devFlags() { // after every account change: signing out of the dev account hides the tab again (unless unlocked)
  let revealed = false;
  try { revealed = localStorage.getItem('flagsRevealed') === '1'; } catch { /* not unlocked */ }
  $('#flagsTab').hidden = !isDevAcct() && !revealed;
  applyFeatures();
}
function applyFeatures() {
  for (const e of $$('[data-feature]')) e.hidden = !featureOn(e.dataset.feature);
  if (!featureOn('envs') && homeMode === 'envs') setMode('all');
  if (!featureOn('apps') && homeMode === 'apps') setMode('all');
  if (!featureOn('vcenter') && homeMode === 'vcenter') setMode('all');
  if (!featureOn('parallels')) { if (homeMode === 'parallels') setMode('all'); if (typeof stopPrlHome === 'function') stopPrlHome(); }
  api.plugins.state(Object.fromEntries(PLUGINS.map(id => [id, featureOn(id)])));
  api.apps?.setEnabled(featureOn('apps'));
  for (const v of views.values()) { const b = v.root.querySelector('.navitem[data-panel="sapps"]'); if (b) b.hidden = !featureOn('apps') || !!v.server.local; }
  for (const v of views.values()) { const b = v.root.querySelector('.navitem[data-panel="docker"]'); if (b) b.hidden = !featureOn('docker') || !!v.server.local; }
  for (const v of views.values()) v.paintScreensNav?.();
  for (const v of views.values()) v.paintPrlNav?.();
  for (const v of views.values()) v.paintSniffNav?.();
}
function setFeature(id, on) {
  try { localStorage.setItem('featureFlags', JSON.stringify({ ...flagState(), [id]: on })); } catch { /* not remembered */ }
  applyFeatures();
}
api.plugins.onToggle((id, on) => { if (PLUGINS.includes(id)) setFeature(id, on); });
function renderFlags() {
  $('#flagsList').replaceChildren(...FEATURES.map(f => {
    const cb = el('input', { type: 'checkbox', checked: featureOn(f.id) });
    cb.onchange = () => setFeature(f.id, cb.checked);
    return el('label', { className: 'row' }, cb, el('b', { textContent: f.label }), el('small', { className: 'muted', textContent: ' — ' + f.desc }));
  }));
}
{
  const tab = $('#flagsTab'), notify = document.querySelector('#settingsForm [data-tab="notify"]');
  let clicks = 0;
  try { tab.hidden = localStorage.getItem('flagsRevealed') !== '1'; } catch { /* stays hidden */ }
  notify.addEventListener('click', () => {
    if (!tab.hidden || ++clicks < 10) return;
    tab.hidden = false;
    try { localStorage.setItem('flagsRevealed', '1'); } catch { /* revealed for this session only */ }
    toast('Feature flags unlocked');
  });
  tab.addEventListener('click', renderFlags);
  applyFeatures();
}

// Instant tooltips: the native title appears after a delay, so show our own tip at once and drop the title.
{
  const tip = el('div', { id: 'tip', hidden: true });
  document.body.append(tip);
  let cur = null;
  const hide = () => { tip.hidden = true; cur = null; };
  onDocs('mouseover', e => {
    const t = e.target.closest?.('[title], [data-title]');
    if (!t || t === cur) return;
    if (t.hasAttribute('title')) { t.dataset.title = t.getAttribute('title'); t.removeAttribute('title'); }
    const text = t.dataset.title;
    if (!text) return hide();
    cur = t;
    if (tip.ownerDocument !== t.ownerDocument) t.ownerDocument.body.append(tip);
    const { innerWidth, innerHeight } = t.ownerDocument.defaultView;
    tip.textContent = text;
    tip.hidden = false;
    const r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(innerWidth - w - 4, r.left + r.width / 2 - w / 2)) + 'px';
    tip.style.top = (r.bottom + h + 8 < innerHeight ? r.bottom + 6 : Math.max(4, r.top - h - 6)) + 'px';
  });
  onDocs('mouseout', e => { if (cur && !cur.contains(e.relatedTarget)) hide(); });
  onDocs('mousedown', hide);
}

// ponytail: application alerts (feature 'apps'): toast + OS notification, then repaint the open server panel / info tab.
api.apps?.onEvent?.(ev => {
  if (!featureOn('apps')) return;
  const body = `${ev.serverName}: ${ev.title || ''}${ev.body ? ' — ' + ev.body : ''}`;
  toast('🔔 ' + body, true);
  if (notifyOn()) notify('EranTerm: ' + ev.appName, body);
  refreshServers().then(() => { paintSrvPanel(); views.get(ev.serverId)?.paintMute?.(); views.get(ev.serverId)?.paintApps?.(); });
});
// A check finished (background or Check now): repaint that server's Applications module.
api.apps?.onStatus?.(({ serverId, appId, info }) => {
  const s = servers.find(x => x.id === serverId);
  if (s) (s.appInfo ||= {})[appId] = info;
  views.get(serverId)?.paintApps?.();
});
// Applications saved: every open server page re-reads its app logs (main restarts / stops the tails that changed)
// and the server lists pick up the pruned status.
api.apps?.onChanged?.(async () => {
  if (!featureOn('apps')) return;
  for (const [id, v] of views) {
    if (v.server?.local || !v.connId || !v.addAppLogs) continue;
    try { v.addAppLogs(await api.apps.connectLogs(v.connId, id)); } catch { /* the next connect resyncs */ }
  }
  await refreshServers();
  paintSrvPanel();
});
