/* global api, el, $, iconBtn, toast, cleanErr, servers, envs, envOfServer, envIcon, groupOf, tintGroup, avMark, avail, tagsOf, groupNames, UNGROUPED */
// Applications panel: Apps (bound to servers, with status), Types (templates), Families (groups).
// Checks run in main (apps.js); this file edits applications.json and shows status from server.appInfo.
// ponytail: no dirty tracking: each editor has Save / Cancel; the whole doc is saved on Save.

const APP_OS = { linux: 'Linux', macos: 'macOS', windows: 'Windows' };
const APP_TABS = { apps: 'Application - Servers', types: 'Applications', families: 'Applications Families' };
const uid = () => Math.random().toString(36).slice(2, 10);
// Optional features of an application, in the order the ＋ buttons show them. blank() = what "＋" adds.
const APP_FEATS = {
  logs: { title: 'Logs', icon: '📄', hint: 'load, tail or record on connect; alert on patterns', blank: () => [{ id: uid(), name: '', path: [], when: [], mode: 'load', alert: { pattern: '', level: 'error' } }] },
  http: { title: 'HTTP check', icon: '🌐', hint: 'GET a URL on the server, check code and body', blank: () => ({ url: '', expectCode: 200, expectBody: '' }) },
  version: { title: 'Version', icon: '🏷', hint: 'command output or HTTP body + regex', blank: () => ({ command: [], regex: '' }) },
  processes: { title: 'Processes', icon: '⚙️', hint: 'running count by command line', blank: () => [{ id: uid(), name: '', cmdMatch: '', when: [], min: 1 }] },
  services: { title: 'Services', icon: '🛎', hint: 'systemd / launchd / Windows service is running', blank: () => [{ id: uid(), name: '', service: '', when: [] }] },
  port: { title: 'TCP port', icon: '🔌', hint: 'port answers on localhost', blank: () => '' },
  osName: { title: 'Installed name', icon: '📦', hint: 'as Inventory lists it; gives the version', blank: () => [] },
};
// Drop features that hold nothing, so the editor shows only what was really set up.
const pruneFeats = t => {
  if (!t.http?.url) delete t.http;
  if (!t.version?.command?.some(r => String(r.value).trim()) && !t.version?.regex) delete t.version;
  if (t.port === '' || t.port == null) delete t.port;
  for (const k of ['logs', 'processes', 'services', 'osName']) if (Array.isArray(t[k]) && !t[k].length) delete t[k];
  return t;
};
const blankType = () => ({ id: '', name: '', intervalSec: 300, path: [] });
const ageOf = at => { const s = Math.round((Date.now() - at) / 1000); return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };

function initApplications(panel) {
  let doc = { types: [], families: [], apps: [], lists: [] }, known = {}, tab = 'apps';
  let cur = null; // { kind: 'apps'|'types', item } while an editor is open
  let hintIds = () => []; // servers the OS selector hint checks against (set by the open editor)
  const root = el('div', { className: 'apps-root' });
  panel.replaceChildren(root);

  const inp = (o, k, attrs = {}) => {
    const e = el('input', attrs);
    e.value = o[k] ?? '';
    e.oninput = () => { o[k] = e.type === 'number' ? (e.value === '' ? '' : Number(e.value)) : e.value; };
    return e;
  };
  const sel = (o, k, opts) => {
    const e = el('select', {}, ...Object.entries(opts).map(([value, textContent]) => el('option', { value, textContent })));
    e.value = o[k] ?? '';
    e.onchange = () => { o[k] = e.value; };
    return e;
  };
  const lbl = (text, ...kids) => el('label', { className: 'apps-f' }, el('small', { className: 'muted', textContent: text }), ...kids);
  const flavorLabel = (os, key) => [...(known[os]?.families || []), ...(known[os]?.flavors || [])].find(f => f.key === key)?.label || key;
  const tLabel = t => [APP_OS[t.os] || t.os, ...(t.flavors?.length ? [t.flavors.map(f => flavorLabel(t.os, f)).join(', ')] : []),
    ...(t.version ? [t.version.replace('>=', '≥').replace('<=', '≤')] : [])].join(' · ');

  // ---------- OS selector: chips + "+ Target" form + hint of bound servers that match ----------
  function osSel(o, k) {
    const box = el('div', { className: 'apps-os' });
    const draw = () => {
      const w = o[k] ||= [];
      const hint = el('small', { className: 'muted' });
      const osS = el('select', {}, ...Object.keys(known).map(v => el('option', { value: v, textContent: APP_OS[v] || v })));
      const t = { os: '', flavors: [] }; // the target being built; flavors come from the same dropdown as Application path rows
      const flavBox = el('span', {});
      const other = el('input', { placeholder: 'Other… (distro IDs, space separated)' });
      const ver = el('input', { placeholder: 'Version: 9, 22.04, >=8, >=8 <10' });
      const fill = () => { t.os = osS.value; t.flavors = []; flavBox.replaceChildren(flavorsDd(t, () => {})); };
      osS.onchange = fill; fill();
      const form = el('div', { className: 'drow', hidden: true }, osS, flavBox, other, ver, el('button', { className: 'primary', textContent: 'Add', onclick: () => {
        w.push({ os: osS.value, flavors: [...t.flavors, ...other.value.split(/\s+/).filter(Boolean)], ...(ver.value.trim() ? { version: ver.value.trim() } : {}) });
        draw();
      } }));
      box.replaceChildren(el('div', { className: 'drow' },
        ...(w.length ? w.map((t, i) => el('span', { className: 'apps-tag' }, tLabel(t), iconBtn('✕', 'Remove', () => { w.splice(i, 1); draw(); }, 'linkbtn')))
          : [el('span', { className: 'muted', textContent: 'All OSes' })]),
        el('button', { className: 'linkbtn', textContent: '+ Target', onclick: () => { form.hidden = !form.hidden; } })), form, hint);
      const ids = hintIds();
      if (ids.length) api.apps.matching(w, ids).then(m => {
        hint.textContent = `Matches now: ${m.map(id => servers.find(s => s.id === id)?.name).filter(Boolean).join(', ') || 'no bound server'}`;
      }).catch(() => {});
    };
    draw();
    return box;
  }

  // ---------- per-OS rows [{when, value}]: OS (All / Linux / Windows / macOS) + flavors dropdown + value ----------
  // No row by default. A new row copies the OS of the row above it. Rows are kept most-specific first
  // (OS + flavors, then OS only, then All), because the first row that matches the server wins.
  const rank = r => (!r.when?.length ? 2 : r.when[0].flavors?.length ? 0 : 1);
  function flavorsDd(t, onChange) {
    const opts = [...(known[t.os]?.families || []), ...(known[t.os]?.flavors || [])];
    const sum = el('summary', {});
    const paint = () => { sum.textContent = t.flavors?.length ? t.flavors.map(f => flavorLabel(t.os, f)).join(', ') : 'All flavors'; };
    paint();
    return el('details', { className: 'apps-dd' }, sum, el('div', { className: 'apps-ddlist' }, ...opts.map(f => el('label', {},
      el('input', { type: 'checkbox', checked: (t.flavors || []).includes(f.key), onchange: e => {
        t.flavors = e.target.checked ? [...(t.flavors || []), f.key] : (t.flavors || []).filter(x => x !== f.key);
        paint(); onChange();
      } }), f.label))));
  }
  function rows(o, k, placeholder, addLabel) {
    const box = el('div', { className: 'apps-rows' });
    const draw = () => {
      const l = o[k] ||= [];
      l.sort((x, y) => rank(x) - rank(y)); // stable: keeps the user's order within a rank
      box.replaceChildren(...l.map(r => {
        const t = r.when?.[0];
        const osS = el('select', {}, el('option', { value: '', textContent: 'All' }),
          ...Object.keys(APP_OS).map(v => el('option', { value: v, textContent: APP_OS[v] })));
        osS.value = t?.os || '';
        osS.onchange = () => { if (osS.value) r.when = [{ os: osS.value, flavors: [] }]; else delete r.when; draw(); };
        return el('div', { className: 'apps-row' }, osS,
          t && (known[t.os]?.flavors?.length || 0) + (known[t.os]?.families?.length || 0) > 1 ? flavorsDd(t, draw) : el('span', { className: 'apps-ddsp' }),
          inp(r, 'value', { className: 'mono', placeholder }),
          iconBtn('✕', 'Remove', () => { l.splice(l.indexOf(r), 1); draw(); }, 'icon danger'));
      }), el('button', { className: 'linkbtn', textContent: addLabel, onclick: () => {
        const os = l.at(-1)?.when?.[0]?.os; // same OS as the last row; nothing else carried over
        l.push(os ? { when: [{ os, flavors: [] }], value: '' } : { value: '' });
        draw();
      } }));
    };
    draw();
    return box;
  }
  // Flavor dropdowns close on a click outside them.
  panel.addEventListener('mousedown', e => { for (const d of panel.querySelectorAll('details.apps-dd[open]')) if (!d.contains(e.target)) d.open = false; });

  // ---------- type fields; for an app, `o` is its overrides and `base` the type (each group is opt-in) ----------
  function fields(o, base, redraw) {
    const tag = (key, sec) => { sec.dataset.feat = key; return sec; };
    // Type (base = null): Path always; every other feature only once added (＋ buttons, like Deployments' steps), ✕ removes it.
    // App (base = its type): only the features the type has, each with an "override" tick.
    const group = (key, title, body) => {
      const f = APP_FEATS[key];
      if (base) {
        const cb = el('input', { type: 'checkbox', checked: key in o, title: 'Override the type\'s value for this app',
          onchange: () => { if (cb.checked) o[key] = structuredClone(base[key] ?? f?.blank() ?? []); else delete o[key]; redraw(); } });
        return tag(key, el('section', { className: 'dcard apps-feat' }, el('header', {}, cb, f ? el('span', { className: 'apps-ficon', textContent: f.icon }) : null, el('b', { textContent: title })), key in o ? body() : null));
      }
      return tag(key, el('section', { className: 'dcard apps-feat' }, el('header', {}, f ? el('span', { className: 'apps-ficon', textContent: f.icon }) : null, el('b', { textContent: title }),
        f?.hint ? el('small', { className: 'muted', textContent: f.hint }) : null, el('span', { className: 'grow' }),
        f ? iconBtn('✕', `Remove ${title}`, () => { delete o[key]; redraw(); }, 'icon danger') : null), body()));
    };
    // dup(x): the copy inserted right below x (a Duplicate button per item when given).
    const list = (arr, add, card, dup) => el('div', { className: 'apps-list' }, ...arr.map((x, i) =>
      el('div', { className: 'apps-item' }, card(x), el('div', { className: 'apps-itemacts' },
        dup ? iconBtn('⧉', 'Duplicate (same settings, no name)', () => { arr.splice(i + 1, 0, dup(x)); redraw(); }, 'icon') : null,
        iconBtn('✕', 'Remove', () => { arr.splice(i, 1); redraw(); }, 'icon danger')))),
    el('button', { className: 'linkbtn', textContent: '＋ Add', onclick: () => { arr.push(add()); redraw(); } }));
    const has = k => (base ? k in base : k in o);
    const svcCard = v => el('div', { className: 'apps-card' }, el('div', { className: 'drow' }, inp(v, 'name', { placeholder: 'Name (optional), e.g. Web server' }),
      inp(v, 'service', { className: 'mono', placeholder: 'Service name: nginx · com.acme.agent · W3SVC', required: true })), lbl('Only on', osSel(v, 'when')));
    const out = [
      group('path', 'Application path', () => rows(o, 'path', '/opt/myapp', '+ Application path')),
      has('osName') && group('osName', 'Application name as listed in OS', () => el('div', {}, rows(o, 'osName', 'e.g. nginx', '+ Application name'),
        el('small', { className: 'muted', textContent: 'Exactly as the server\'s Inventory → Apps (or Packages) lists it, any case. Its version is used when no Version check is set.' }))),
      has('port') && group('port', 'TCP port', () => inp(o, 'port', { type: 'number', min: 1, max: 65535, className: 'num' })),
      has('http') && group('http', 'HTTP check', () => el('div', { className: 'drow' }, inp(o.http, 'url', { className: 'mono w2', placeholder: 'http://localhost:8080/health' }),
        inp(o.http, 'expectCode', { type: 'number', className: 'num', title: 'Expected status code' }),
        inp(o.http, 'expectBody', { className: 'mono', placeholder: 'body regex (optional)' }))),
      has('version') && group('version', 'Version', () => el('div', {}, rows(o.version, 'command', '{app}/bin/myapp --version', '+ Version command'),
        lbl('Regex (over the command output or HTTP body)', inp(o.version, 'regex', { className: 'mono', placeholder: '(\\d+(\\.\\d+)+)' })))),
      has('logs') && group('logs', 'Logs', () => list(o.logs, () => ({ id: uid(), name: '', path: [], when: [], mode: 'load', alert: { pattern: '', level: 'error' } }), l => {
        l.alert ||= { pattern: '', level: 'error' };
        return el('div', { className: 'apps-card' }, el('div', { className: 'drow' }, inp(l, 'name', { placeholder: 'Name, e.g. Server log', required: true }),
          sel(l, 'mode', { none: 'None', load: 'Load on connect', tail: 'Tail on connect', record: 'Record in background' }),
          inp(l.alert, 'pattern', { className: 'mono', placeholder: 'Alert pattern, e.g. ERROR|FATAL' }),
          sel(l.alert, 'level', { info: 'info', warn: 'warn', error: 'error' })),
        rows(l, 'path', '{app}/logs/server.log', '+ Log path'), lbl('Only on', osSel(l, 'when')));
      }, l => ({ ...structuredClone(l), id: uid(), name: '' }))),
      has('processes') && group('processes', 'Processes', () => list(o.processes, () => ({ id: uid(), name: '', cmdMatch: '', when: [], min: 1 }), p =>
        el('div', { className: 'apps-card' }, el('div', { className: 'drow' }, inp(p, 'name', { placeholder: 'Name' }),
          inp(p, 'cmdMatch', { className: 'mono', placeholder: 'Command-line match, e.g. myapp-worker' }),
          lbl('min', inp(p, 'min', { type: 'number', min: 0, className: 'num' }))), lbl('Only on', osSel(p, 'when'))))),
      has('services') && group('services', 'Services', () => list(o.services, () => ({ id: uid(), name: '', service: '', when: [] }), svcCard,
        v => ({ ...structuredClone(v), id: uid(), name: '' }))),
    ].filter(Boolean);
    // Sections in the order the features were added (object key order: a newly added one lands at the bottom); path first.
    const order = Object.keys(base || o).filter(k => k !== 'path');
    out.sort((x, y) => (x.dataset.feat === 'path' ? -1 : y.dataset.feat === 'path' ? 1 : order.indexOf(x.dataset.feat) - order.indexOf(y.dataset.feat)));
    if (base) return out;
    const missing = Object.entries(APP_FEATS).filter(([k]) => !(k in o));
    return [...out, missing.length ? el('div', { className: 'dstepadd apps-addfeat' },
      el('span', { className: 'muted', textContent: out.length > 1 ? 'Add a feature:' : 'Add the first feature:' }),
      ...missing.map(([k, f]) => el('button', { title: f.hint || '', onclick: () => { o[k] = f.blank(); redraw(); } }, el('span', { textContent: f.icon }), ` ${f.title}`))) : null];
  }
  // Drop empty rows / alerts before saving (the engine ignores them anyway).
  const clean = o => {
    const rowsOk = l => l?.filter(r => String(r.value).trim());
    if (o.path) o.path = rowsOk(o.path);
    if (o.version) o.version.command = rowsOk(o.version.command);
    o.logs?.forEach(l => { l.path = rowsOk(l.path); if (!l.alert?.pattern) delete l.alert; });
    if (o.logs) o.logs = o.logs.filter(l => l.name || l.path.length);
    if (o.processes) o.processes = o.processes.filter(p => p.cmdMatch);
    if (o.services) o.services = o.services.filter(v => String(v.service || '').trim());
  };

  // ---------- load / save ----------
  async function load() {
    try { [doc, known] = await Promise.all([api.apps.list(), api.apps.known()]); doc.lists ||= []; } catch (e) { toast(cleanErr(e), true); }
    render();
  }
  async function persist(next) {
    try { doc = await api.apps.save(next); cur = null; render(); return true; } catch (e) { toast(cleanErr(e), true); return false; }
  }
  const upsert = (kind, item) => {
    item.id ||= uid();
    const l = doc[kind], i = l.findIndex(x => x.id === item.id);
    return { ...doc, [kind]: i < 0 ? [...l, item] : l.map(x => (x.id === item.id ? item : x)) };
  };
  async function remove(kind, item) {
    if (!confirm(`Delete "${item.name}"?`)) return;
    persist({ ...doc, [kind]: doc[kind].filter(x => x.id !== item.id),
      ...(kind === 'families' ? { types: doc.types.map(t => (t.familyId === item.id ? { ...t, familyId: '' } : t)) } : {}) });
  }
  const bar = (item, kind, extra) => el('div', { className: 'dhead' }, el('span', { className: 'grow' }), extra,
    el('button', { className: 'primary', textContent: 'Save', onclick: () => { if (!String(item.name).trim()) return toast('Give it a name.', true);
      if (((kind === 'types' ? item : item.overrides)?.logs || []).some(l => !String(l.name || '').trim())) return toast('Every log needs a name (a duplicated log starts without one).', true); clean(kind === 'types' ? item : item.overrides || {}); if (kind === 'types') pruneFeats(item);
      if (item.rules) { item.rules.names = (item.rules.names || []).filter(x => String(x.value || '').trim()); if (!item.rules.when?.length) delete item.rules.when; } persist(upsert(kind, item)); } }),
    el('button', { textContent: 'Cancel', onclick: () => { cur = null; render(); } }));

  // ---------- render ----------
  function render() {
    const tabs = el('nav', { className: 'apps-tabs' }, ...Object.entries(APP_TABS).map(([k, t]) =>
      el('button', { className: 'apps-tab' + (k === tab ? ' on' : ''), textContent: t, onclick: () => { tab = k; cur = null; render(); } })));
    const body = cur ? typeEditor() : tab === 'apps' ? appsTab() : tab === 'types' ? typesTab() : familiesTab();
    root.replaceChildren(tabs, el('div', { className: 'apps-body' }, body));
  }
  const open = (kind, item) => { cur = { kind, item: kind === 'types' ? pruneFeats(structuredClone(item)) : structuredClone(item) }; render(); };

  function chip(app, s, short) { // short: without the server name (the row already shows it)
    const i = s.appInfo?.[app.id];
    const c = el('button', { className: `apps-chip ${i?.status || 'unknown'}`, title: 'Check this server now',
      textContent: [...(short ? [] : [s.name]), ...(i ? [APP_OS[i.os] || i.os, i.status, i.version, ageOf(i.at)].filter(Boolean) : ['not checked'])].join(' · '),
      onclick: () => check(app, s.id) });
    return c;
  }
  async function check(app, serverId) {
    try {
      const res = await api.apps.check(app.id, serverId);
      for (const r of res) { const s = servers.find(x => x.id === r.serverId); if (s) (s.appInfo ||= {})[app.id] = r.info; }
      render();
    } catch (e) { toast(cleanErr(e), true); }
  }

  // ---------- compact configuration summary (click a line to show / hide it) ----------
  const shown = new Set(); // ids whose summary is open
  const toggle = id => { shown[shown.has(id) ? 'delete' : 'add'](id); render(); };
  const whenTxt = w => (w?.length ? w.map(tLabel).join(' / ') : 'All');
  const perOs = l => (l || []).filter(r => r.value).map(r => `${whenTxt(r.when)}: ${r.value}`).join(' · ');
  // Summary: one tile per configured feature (icon, title, compact content); OS-specific values carry an OS badge.
  function summary(c) {
    const osB = w => el('span', { className: 'apps-osb' + (w?.length ? '' : ' all'), textContent: whenTxt(w) });
    const perOsEls = l => (l || []).filter(r => String(r.value).trim()).map(r => el('div', { className: 'apps-sline' }, osB(r.when), el('code', { textContent: r.value })));
    const line = (main, ...extra) => el('div', { className: 'apps-sline' }, typeof main === 'string' ? el('span', { textContent: main }) : main, ...extra.filter(Boolean));
    const badge = (t, cls = '') => el('span', { className: 'apps-sbadge ' + cls, textContent: t });
    const tile = (icon, title, kids, wide) => (kids.length ? el('div', { className: 'apps-stile' + (wide ? ' wide' : '') },
      el('header', {}, el('span', { className: 'apps-ficon', textContent: icon }), el('b', { textContent: title }), el('small', { textContent: kids.length > 1 ? String(kids.length) : '' })), ...kids) : null);
    const tiles = [
      tile('📁', 'Application path', perOsEls(c.path), true),
      tile('📦', 'Installed name', perOsEls(c.osName)),
      tile('🔌', 'TCP port', c.port ? [line(el('code', { textContent: `localhost:${c.port}` }))] : []),
      tile('🌐', 'HTTP check', c.http?.url ? [line(el('code', { textContent: c.http.url })), line(badge(`expect ${c.http.expectCode || 200}`, 'ok'), c.http.expectBody && badge(`/${c.http.expectBody}/`))] : []),
      tile('🏷', 'Version', [...perOsEls(c.version?.command), ...(c.version?.regex ? [line(badge(`/${c.version.regex}/`))] : [])]),
      tile('📄', 'Logs', (c.logs || []).map(l => line(el('b', { textContent: l.name || '(no name)' }), badge({ load: 'load', tail: '● tail', record: '⏺ record', none: 'off' }[l.mode || 'none'], l.mode),
        l.alert?.pattern && badge(`🔔 /${l.alert.pattern}/`, l.alert.level), l.when?.length ? osB(l.when) : null)), true),
      tile('⚙️', 'Processes', (c.processes || []).map(x => line(el('b', { textContent: x.name || x.cmdMatch }), badge(`≥ ${x.min ?? 1}`), x.when?.length ? osB(x.when) : null))),
      tile('🛎', 'Services', (c.services || []).map(v => line(el('b', { textContent: v.name || v.service }), v.name ? el('code', { textContent: v.service }) : null, v.when?.length ? osB(v.when) : null))),
    ].filter(Boolean);
    return el('div', { className: 'apps-sum' },
      el('div', { className: 'apps-sumhead' }, badge(`⏱ every ${c.intervalSec || 300}s`), badge(`${tiles.length} feature${tiles.length === 1 ? '' : 's'}`)),
      tiles.length ? el('div', { className: 'apps-stiles' }, ...tiles) : el('p', { className: 'muted', textContent: 'Nothing configured yet — Edit to add features.' }));
  }
  // Duplicate: same settings, new id, "<name> - copy"; an app copy is bound to no servers.
  const duplicate = (kind, item) => persist(upsert(kind, { ...structuredClone(item), id: '', name: `${item.name} - copy`, ...(kind === 'types' ? { serverIds: [], listId: '', rules: {} } : {}) }));

  // ---------- Application - Servers: Applications › Environments › Groups › Servers (like the Environments page) ----------
  // An app's servers are its own (direct) or an Servers List shared by several apps (app.listId).
  const ui = { app: null, env: null, group: null, q: '', state: 'all' };
  // own = picked by hand (or its Servers List); idsOf = own + the servers its rules match now (a.matched, computed in main).
  const ownIds = a => (a.listId ? doc.lists.find(l => l.id === a.listId)?.serverIds : a.serverIds) || [];
  const matchedOf = a => a.matched || doc.apps?.find(x => x.id === a.id)?.matched || []; // computed in main (apps:list)
  const idsOf = a => [...new Set([...ownIds(a), ...matchedOf(a)])];
  const setIds = (a, ids) => {
    const l = a.listId && doc.lists.find(x => x.id === a.listId);
    persist(l ? { ...doc, lists: doc.lists.map(x => (x === l ? { ...l, serverIds: ids } : x)) }
      : { ...doc, types: doc.types.map(x => (x.id === a.id ? { ...x, serverIds: ids } : x)) });
  };
  const stateOk = s => { // same states as All Servers
    const st = avail[s.id]?.server;
    return ui.state === 'all' || (ui.state === 'up' ? st === 'up' : ui.state === 'down' ? st && st !== 'up' : !st);
  };
  const srvHit = s => !ui.q || [s.name, s.host, s.username, s.group, s.details, ...tagsOf(s)].join(' ').toLowerCase().includes(ui.q);
  const UNG = '\u0000';
  const grpOf = s => (s.group ? s.group : UNG);

  function appsTab() {
    const appHit = a => !ui.q || [a.name, doc.families.find(f => f.id === a.familyId)?.name].join(' ').toLowerCase().includes(ui.q);
    const srvOf = a => idsOf(a).map(id => servers.find(s => s.id === id)).filter(Boolean);
    const shownSrv = a => srvOf(a).filter(s => stateOk(s) && (appHit(a) || srvHit(s)));
    const list = doc.types.filter(a => appHit(a) || (ui.q && srvOf(a).some(srvHit))).sort((x, y) => x.name.localeCompare(y.name));
    if (!list.some(a => a.id === ui.app)) ui.app = list[0]?.id || null;
    const a = list.find(x => x.id === ui.app);
    const mine = a ? shownSrv(a) : [];
    const envIds = envs.list.map(e => e.id).filter(id => mine.some(s => envOfServer(s) === id));
    if (!envIds.includes(ui.env)) ui.env = envIds[0] || null;
    const inEnv = mine.filter(s => envOfServer(s) === ui.env);
    const grps = [...new Set(inEnv.map(grpOf))].sort((x, y) => (x === UNG) - (y === UNG) || x.localeCompare(y));
    if (!grps.includes(ui.group)) ui.group = grps[0] ?? null;
    const inGrp = inEnv.filter(s => grpOf(s) === ui.group).sort((x, y) => x.name.localeCompare(y.name));
    const acts = (...b) => el('span', { className: 'iacts' }, ...b);
    const item = (cls, kids, onclick, title) => el('div', { className: 'it ' + cls, title: title || '', onclick }, ...kids);
    const drop = ids => a && setIds(a, ownIds(a).filter(id => !ids.includes(id))); // rule-matched servers stay (change the rules)
    const hd = (text, ...btns) => el('div', { className: 'hd' }, el('span', { textContent: text }), el('span', { className: 'ab' }, ...btns));

    const col1 = list.map(x => item('appit' + (x.id === ui.app ? ' on' : ''), [
      el('span', { className: 'g', textContent: x.name }),
      x.listId ? el('small', { className: 'apps-lbadge', textContent: '☰', title: `Uses the list ${doc.lists.find(l => l.id === x.listId)?.name || '?'}` }) : null,
      el('small', { className: 'cnt', textContent: String(srvOf(x).length) }), el('span', { className: 'chev', textContent: '›' }),
      acts(iconBtn('⟳', 'Check now', () => check(x)), iconBtn('✎', 'Edit', () => open('types', x)), iconBtn('⧉', 'Duplicate (no servers)', () => duplicate('types', x)),
        iconBtn('🗑', 'Delete', () => remove('types', x), 'icon danger'))],
    () => { ui.app = x.id; ui.env = ui.group = null; render(); }, `${doc.families.find(f => f.id === x.familyId)?.name || 'No family'} · ${srvOf(x).length} servers`));
    const col2 = envIds.map(id => { const e = envs.list.find(x => x.id === id), ids = mine.filter(s => envOfServer(s) === id).map(s => s.id);
      return item('envit' + (id === ui.env ? ' on' : ''), [el('span', { className: 'dot', style: `background:${e.color || 'var(--muted)'}` }),
        el('span', { className: 'g', textContent: `${envIcon(e)} ${e.name}` }), el('small', { className: 'cnt', textContent: String(ids.length) }),
        el('span', { className: 'chev', textContent: '›' }), acts(iconBtn('✕', `Remove the ${ids.length} servers in ${e.name} from ${a.name}`, () => drop(ids), 'icon danger'))],
      () => { ui.env = id; ui.group = null; render(); }); });
    const col3 = grps.map(g => { const ids = inEnv.filter(s => grpOf(s) === g).map(s => s.id), name = g === UNG ? 'Ungrouped' : g;
      return tintGroup(item('grpit' + (g === ui.group ? ' on' : '') + (g === UNG ? ' muted' : ''), [el('span', { className: 'gico', textContent: g === UNG ? '▢' : '▣' }),
        el('span', { className: 'g', textContent: name }), el('small', { className: 'cnt', textContent: String(ids.length) }), el('span', { className: 'chev', textContent: '›' }),
        acts(iconBtn('✕', `Remove the ${ids.length} servers in ${name} from ${a.name}`, () => drop(ids), 'icon danger'))],
      () => { ui.group = g; render(); }), g === UNG ? '' : g); });
    const col4 = inGrp.map(s => item('srvit', [avMark(s.id, 'server'), el('span', { className: 'g', textContent: s.name }), el('small', { className: 'ip mono', textContent: s.host }),
      chip(a, s, true), ownIds(a).includes(s.id) ? acts(iconBtn('✕', `Remove ${s.name} from ${a.name}`, () => drop([s.id]), 'icon danger'))
        : el('small', { className: 'apps-auto', textContent: 'auto', title: 'Assigned by this set\'s rules: edit the set to change them' })]));
    const empty = t => el('p', { className: 'muted pad', textContent: t });
    const addBtn = a ? el('button', { className: 'primary sm', textContent: '＋ Add servers', title: 'Pick environments, groups or servers (multi-select)', onclick: () => pickServers(a) }) : null;

    const q = el('input', { type: 'search', className: 'search', placeholder: 'Search apps, servers, IPs, tags…', value: ui.q });
    q.oninput = () => { ui.q = q.value.trim().toLowerCase(); render(); q.focus(); q.setSelectionRange(q.value.length, q.value.length); };
    const st = el('select', { title: 'Filter by availability' }, ...Object.entries({ all: 'All states', up: '● Available', down: '● Not available', none: '○ Not checked' })
      .map(([value, textContent]) => el('option', { value, textContent })));
    st.value = ui.state; st.onchange = () => { ui.state = st.value; render(); };
    return el('div', { className: 'apps-srvtab' },
      el('div', { className: 'dhead' }, q, st, el('span', { className: 'grow' }),
        el('button', { className: 'primary', textContent: '＋ New application', onclick: () => open('types', blankType()) })),
      el('div', { className: 'envcols appcols' },
        el('div', { className: 'col' }, hd('Applications'), ...(col1.length ? col1 : [empty('No applications yet: ＋ New application.')])),
        el('div', { className: 'col' }, hd('Environments', addBtn), ...(col2.length ? col2 : [empty(a ? (idsOf(a).length ? 'No server matches the filters.' : 'No servers yet: ＋ Add servers.') : '')])),
        el('div', { className: 'col' }, hd(ui.env ? `Groups in ${envs.list.find(e => e.id === ui.env)?.name}` : 'Groups'), ...col3),
        el('div', { className: 'col' }, hd(ui.group == null ? 'Servers' : `Servers in ${ui.group === UNG ? 'Ungrouped' : ui.group}`), ...col4)),
      a && shown.has(a.id) ? summary(a) : null);
  }

  // Add servers like Broadcast: environments › groups › servers, a checkbox at every level (multi-select).
  function pickServers(a) {
    const sel = new Set(ownIds(a));
    const ssh = servers.filter(x => x.type !== 'rdp');
    let q = '';
    const dlg = el('dialog', { className: 'apps-pick' });
    const tree = el('div', { className: 'apps-tree' });
    const tri = (ids, label, extra) => {
      const n = ids.filter(id => sel.has(id)).length;
      const cb = el('input', { type: 'checkbox', checked: !!ids.length && n === ids.length, onclick: e => e.stopPropagation(),
        onchange: e => { ids.forEach(id => sel[e.target.checked ? 'add' : 'delete'](id)); paint(); } });
      cb.indeterminate = n > 0 && n < ids.length;
      return [cb, label, el('small', { textContent: `${n}/${ids.length}` }), extra];
    };
    const folded = new Set(); // everything starts expanded; remembers what you fold while the dialog is open
    // tint(summary): colors the row like Broadcast's Add server list (group color / environment color).
    const det = (key, summary, kids, tint) => { const sm = el('summary', {}, ...summary); tint?.(sm); const d = el('details', { open: !!q || !folded.has(key) }, sm, ...kids);
      d.ontoggle = () => { if (!q) folded[d.open ? 'delete' : 'add'](key); }; return d; };
    const hit = s => !q || [s.name, s.host, s.username, s.group, s.details, ...tagsOf(s)].join(' ').toLowerCase().includes(q);
    const paint = () => {
      // Only the environment picked in the main Environments switcher (All = every one).
      const envNodes = envs.list.filter(e => curEnv === 'all' || e.id === curEnv).map(e => {
        const inE = ssh.filter(s => envOfServer(s) === e.id && hit(s));
        if (!inE.length) return null;
        const gs = [...new Set(inE.map(grpOf))].sort((x, y) => (x === UNG) - (y === UNG) || x.localeCompare(y));
        const envTint = sm => { sm.classList.add('gc', 'genv'); if (e.color) sm.style.setProperty('--gc', e.color); else sm.classList.add('enone'); }; // no color: striped mark
        return det('e:' + e.id, tri(inE.map(s => s.id), el('span', { textContent: `${envIcon(e)} ${e.name}` })), gs.map(g => {
          const inG = inE.filter(s => grpOf(s) === g).sort((x, y) => x.name.localeCompare(y.name));
          return el('div', { className: 'apps-pgrp' }, det('g:' + e.id + g, tri(inG.map(s => s.id), el('span', { className: 'apps-gname', textContent: g === UNG ? 'Ungrouped' : g })),
            inG.map(s => el('label', { className: 'bcitem row' }, el('input', { type: 'checkbox', checked: sel.has(s.id), onchange: ev => { sel[ev.target.checked ? 'add' : 'delete'](s.id); paint(); } }),
              el('b', { textContent: s.name }), el('small', { className: 'mono', textContent: `${s.username || ''}@${s.host}` }))), sm => { tintGroup(sm, g === UNG ? '' : g); if (!sm.classList.contains('gc')) sm.classList.add('gc', 'gnone'); })); // no color: a neutral mark
        }), envTint);
      }).filter(Boolean);
      tree.replaceChildren(...(envNodes.length ? envNodes : [el('p', { className: 'muted', textContent: 'No matching servers.' })]));
      count.textContent = `${sel.size} selected`;
    };
    const count = el('small', { className: 'muted' });
    const qi = el('input', { type: 'search', className: 'search', placeholder: 'Filter servers…', oninput: () => { q = qi.value.trim().toLowerCase(); paint(); } });
    dlg.append(...[el('h3', { textContent: `Servers of ${a.name}` }), matchedOf(a).length ? el('p', { className: 'hint', textContent: `${matchedOf(a).length} more come from the application's automatic rules (not listed here).` }) : null, qi, tree,
      el('menu', {}, count, el('span', { className: 'grow' }), el('button', { textContent: 'Cancel', onclick: () => dlg.close() }),
        el('button', { className: 'primary', textContent: 'Apply', onclick: () => { dlg.close(); setIds(a, [...sel]); } }))].filter(Boolean)); // append() would print a null as "null"
    dlg.onclose = () => dlg.remove();
    document.body.append(dlg);
    paint();
    dlg.showModal();
  }




  function typesTab() {
    return el('div', {}, el('div', { className: 'dhead' }, el('button', { className: 'primary', textContent: '＋ New application', onclick: () => open('types', blankType()) })),
      ...doc.types.map(t => el('div', { className: 'dcard' },
        el('div', { className: 'apps-line apps-click', title: 'Show / hide the configuration', onclick: e => { if (!e.target.closest('button')) toggle(t.id); } },
          el('b', { textContent: t.name }),
          el('small', { className: 'muted', textContent: `every ${t.intervalSec}s · ${idsOf(t).length} server(s)` }), el('span', { className: 'grow' }),
          el('button', { textContent: 'Edit', onclick: () => open('types', t) }), el('button', { textContent: 'Duplicate', onclick: () => duplicate('types', t) }),
          el('button', { textContent: 'Delete', onclick: () => remove('types', t) })),
        shown.has(t.id) ? summary(t) : null)),
      doc.types.length ? null : el('p', { className: 'empty muted', textContent: 'No types yet.' }));
  }
  function typeEditor() {
    const t = cur.item, a = t;
    a.rules ||= {}; a.rules.names ||= []; a.rules.ips ||= [];
    hintIds = () => idsOf(t);
    // Assign servers automatically: OS, name, IP; every filled category must match, any entry inside one may.
    const r = a.rules, preview = el('div', { className: 'apps-rprev' });
    const refresh = () => api.apps.matchRules(r).then(ids => {
      a.matched = ids; // preview only (main strips it on save)
      const names = ids.map(id => servers.find(x => x.id === id)?.name).filter(Boolean);
      preview.replaceChildren(el('b', { textContent: `${ids.length} server${ids.length === 1 ? '' : 's'} match now` }),
        ...names.slice(0, 12).map(n => el('span', { className: 'apps-sbadge', textContent: n })), names.length > 12 ? el('small', { className: 'muted', textContent: `+${names.length - 12} more` }) : null);
    }).catch(() => {});
    const nameRows = el('div', { className: 'apps-rlist' });
    const paintNames = () => nameRows.replaceChildren(...r.names.map((x, i) => el('div', { className: 'apps-row' },
      sel(x, 'mode', { contains: 'Name contains', exact: 'Exact name' }), inp(x, 'value', { placeholder: 'e.g. web-' }),
      iconBtn('✕', 'Remove', () => { r.names.splice(i, 1); paintNames(); refresh(); }, 'icon danger'))),
    el('button', { className: 'linkbtn', textContent: '+ Name rule', onclick: () => { r.names.push({ mode: 'contains', value: '' }); paintNames(); } }));
    paintNames();
    nameRows.addEventListener('input', refresh); nameRows.addEventListener('change', refresh);
    const ips = el('textarea', { className: 'mono', rows: 3, placeholder: '10.0.0.5\n10.0.0.0/24\n10.0.0.10-10.0.0.40', value: r.ips.join('\n') });
    ips.oninput = () => { r.ips = ips.value.split(/[\n,]+/).map(x => x.trim()).filter(Boolean); refresh(); };
    const os = osSel(r, 'when');
    os.addEventListener('click', () => setTimeout(refresh, 0)); // chips added / removed
    refresh();

    return el('div', { className: 'deditor' }, bar(t, 'types'),
      el('section', { className: 'dcard' }, el('div', { className: 'drow' }, lbl('Name', inp(t, 'name', { placeholder: 'e.g. Java service' })),
        lbl('Check every (s)', inp(t, 'intervalSec', { type: 'number', min: 10, className: 'num' })),
        lbl('Family', sel(t, 'familyId', { '': '— none —', ...Object.fromEntries(doc.families.map(x => [x.id, x.name])) }))),
        el('small', { className: 'muted', textContent: `${ownIds(t).length} servers picked by hand: add or remove them in Application - Servers (＋ Add servers).` })),
      ...fields(t, null, render),
      el('section', { className: 'dcard apps-feat' }, el('header', {}, el('span', { className: 'apps-ficon', textContent: '🎯' }), el('b', { textContent: 'Assign servers automatically' }),
        el('small', { className: 'muted', textContent: 'every filled criterion must match; any line inside one may' })),
        lbl('OS type', os), el('div', { className: 'apps-f' }, el('small', { className: 'muted', textContent: 'Server name' }), nameRows),
        lbl('IP — one per line: an address, a CIDR (10.0.0.0/24) or a range (10.0.0.10-10.0.0.40)', ips), preview));
  }
  function familiesTab() {
    const fam = structuredClone(doc.families);
    return el('div', { className: 'dcard' }, ...fam.map((f, i) => el('div', { className: 'drow' }, inp(f, 'name', { placeholder: 'Family name' }),
      iconBtn('✕', 'Remove', () => remove('families', doc.families[i]), 'icon danger'))),
    el('div', { className: 'drow' }, el('button', { textContent: '＋ Add family', onclick: () => { fam.push({ id: uid(), name: '' }); persist({ ...doc, families: fam }); } }),
      el('button', { className: 'primary', textContent: 'Save', onclick: () => persist({ ...doc, families: fam.filter(f => f.name.trim()) }) })));
  }

  api.apps.onStatus(({ serverId, appId, info }) => {
    const s = servers.find(x => x.id === serverId);
    if (s) (s.appInfo ||= {})[appId] = info;
    if (!cur && tab === 'apps') render();
  });
  load();
  return { reload: load };
}
