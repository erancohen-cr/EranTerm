/* global api, el, $, iconBtn, tiBtn, toast, cleanErr, servers, envs, envOfServer, envIcon, groupOf, tintGroup, avMark, avail, tagsOf, groupNames, UNGROUPED, under, above, groupTree, subGroups, groupText */
// Applications panel: Apps (bound to servers, with status), Types (templates).
// Checks run in main (apps.js); this file edits applications.json and shows status from server.appInfo.
// ponytail: no dirty tracking: each editor has Save / Cancel; the whole doc is saved on Save.

const APP_OS = { linux: 'Linux', macos: 'macOS', windows: 'Windows' };
const APP_TABS = { apps: 'Application - Servers', types: 'Applications' };
const uid = () => Math.random().toString(36).slice(2, 10);
// Optional features of an application, in the order the ＋ buttons show them. blank() = what "＋" adds.
const APP_FEATS = {
  logs: { title: 'Logs', icon: '📄', hint: 'load, tail or record on connect; alert on patterns', blank: () => [{ id: uid(), name: '', path: [], when: [], mode: 'load', alert: { pattern: '', level: 'error' } }] },
  http: { title: 'HTTP check', icon: '🌐', hint: 'GET a URL on the server, check code and body', blank: () => ({ url: '', expectCode: 200, expectBody: '' }) },
  appName: { title: 'Application name', icon: '🔤', hint: 'as the server reports it: command, registry, conf file or URL', blank: () => ({ command: [], regex: '' }) },
  version: { title: 'Version', icon: '🏷', hint: 'command, registry, conf file or URL', blank: () => ({ command: [], regex: '' }) },
  processes: { title: 'Processes', icon: '⚙️', hint: 'running count by command line', blank: () => [{ id: uid(), name: '', cmdMatch: '', when: [], min: 1 }] },
  services: { title: 'Services', icon: '🛎', hint: 'systemd / launchd / Windows service is running', blank: () => [{ id: uid(), name: '', service: '', when: [] }] },
  port: { title: 'TCP port', icon: '🔌', hint: 'port answers on localhost', blank: () => '' },
  registry: { title: 'Registry', icon: '🗝', hint: 'Windows only: show values of a key, or warn when one is wrong', blank: () => [{ id: uid(), name: '', key: '', values: [] }] },
  osName: { title: 'Installed name', icon: '📦', hint: 'as Inventory lists it; gives the version', blank: () => [] },
};
// Which sources of a name or a version are filled in (both are set up the same way).
const anyRow = l => !!l?.some(r => String(r.value).trim());
const verSources = v => ({ cmd: anyRow(v?.command), reg: anyRow(v?.reg), file: anyRow(v?.file), url: anyRow(v?.url) });
const hasSource = v => Object.values(verSources(v)).some(Boolean) || !!v?.regex;
// Drop features that hold nothing, so the editor shows only what was really set up.
const pruneFeats = t => {
  if (!t.http?.url) delete t.http;
  for (const k of ['appName', 'version']) if (!hasSource(t[k])) delete t[k];
  if (t.port === '' || t.port == null) delete t.port;
  for (const k of ['logs', 'processes', 'services', 'osName', 'registry']) if (Array.isArray(t[k]) && !t[k].length) delete t[k];
  return t;
};
const blankType = () => ({ id: '', name: '', intervalSec: 300, path: [] });
const ageOf = at => { const s = Math.round((Date.now() - at) / 1000); return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };

function initApplications(panel) {
  let doc = { types: [], apps: [], lists: [] }, known = {}, tab = 'apps';
  let cur = null; // { kind: 'apps'|'types', item } while an editor is open
  // Editor UI state lives here (not in the DOM): sections left open, rows/items shown as labels. Reset by open().
  // ponytail: labels keyed by the row object itself (WeakSet), so no ids are added to the saved data.
  const openSecs = new Set(), editing = new WeakSet(); // rows opened for editing; any other row with a value shows as a label
  const filled = x => [x.value, x.name, x.cmdMatch, x.service, x.key].some(v => String(v ?? '').trim()); // empty rows stay in edit mode
  const fold = arr => arr.forEach(x => editing.delete(x)); // before adding a row: the existing ones become labels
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
  const flavorLabel = (os, key) => [...(known[os]?.families || []), ...(known[os]?.flavors || [])].find(f => f.key === key)?.label || `⚠ ${key} (unknown distro)`;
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
      const other = el('input', { placeholder: 'Other distro ID (not a service name), e.g. nixos' });
      const ver = el('input', { placeholder: 'Version: 9, 22.04, >=8, >=8 <10' });
      const fill = () => { t.os = osS.value; t.flavors = []; flavBox.replaceChildren(flavorsDd(t, () => {})); };
      osS.onchange = fill; fill();
      const form = el('div', { className: 'drow', hidden: true }, osS, flavBox, other, ver, el('button', { className: 'primary', textContent: 'Add', onclick: () => {
        w.push({ os: osS.value, flavors: [...t.flavors, ...other.value.split(/\s+/).filter(Boolean)], ...(ver.value.trim() ? { version: ver.value.trim() } : {}) });
        draw();
      } }));
      box.replaceChildren(el('div', { className: 'drow' },
        ...(w.length ? w.map((t, i) => el('span', { className: 'apps-tag' }, tLabel(t), tiBtn('trash', 'Remove', () => { w.splice(i, 1); draw(); }, 'linkbtn')))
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
  function rows(o, k, placeholder, addLabel, rx, oses = Object.keys(APP_OS)) { // rx: placeholder of an optional regex per row
    const box = el('div', { className: 'apps-rows' });
    const draw = () => {
      const l = o[k] ||= [];
      l.sort((x, y) => rank(x) - rank(y)); // stable: keeps the user's order within a rank
      box.replaceChildren(...l.map(r => {
        const t = r.when?.[0];
        const osS = el('select', {}, el('option', { value: '', textContent: 'All' }),
          ...oses.map(v => el('option', { value: v, textContent: APP_OS[v] })));
        osS.value = t?.os || '';
        osS.onchange = () => { if (osS.value) r.when = [{ os: osS.value, flavors: [] }]; else delete r.when; draw(); };
        if (!editing.has(r) && filled(r)) return el('div', { className: 'apps-row apps-lab', title: 'Click to edit', onclick: () => { editing.add(r); draw(); } },
          osB(r.when), el('code', { textContent: r.value }), rx && r.regex ? badge(`/${r.regex}/`) : null);
        return el('div', { className: 'apps-row' }, osS,
          t && (known[t.os]?.flavors?.length || 0) + (known[t.os]?.families?.length || 0) > 1 ? flavorsDd(t, draw) : el('span', { className: 'apps-ddsp' }),
          inp(r, 'value', { className: 'mono', placeholder }),
          rx ? inp(r, 'regex', { className: 'mono apps-rx', placeholder: rx, title: 'Regex (optional)' }) : null,
          iconBtn('✓', 'Done', () => { if (filled(r)) { editing.delete(r); draw(); } }, 'icon'),
          tiBtn('trash', 'Remove', () => { l.splice(l.indexOf(r), 1); draw(); }, 'icon danger'));
      }), el('button', { className: 'linkbtn', textContent: addLabel, onclick: () => {
        fold(l);
        const os = l.at(-1)?.when?.[0]?.os; // same OS as the last row; nothing else carried over
        const nr = os ? { when: [{ os, flavors: [] }], value: '' } : { value: '' };
        editing.add(nr); l.push(nr); // stays editable until ✓, even once it has a value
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
    // Type (base = null): Path always; every other feature only once added (＋ buttons, like Deployments' steps), the trash button removes it.
    // App (base = its type): only the features the type has, each with an "override" tick.
    const group = (key, title, body) => {
      const f = APP_FEATS[key], ic = f ? el('span', { className: 'apps-ficon', textContent: f.icon }) : null;
      if (base) {
        const cb = el('input', { type: 'checkbox', checked: key in o, title: 'Override the type\'s value for this app',
          onchange: () => { if (cb.checked) { o[key] = structuredClone(base[key] ?? f?.blank() ?? []); openSecs.add(key); } else delete o[key]; redraw(); } });
        return tag(key, foldable(key, [cb, ic, el('b', { textContent: title })], key in o && body, 'dcard apps-feat'));
      }
      return tag(key, foldable(key, [ic, el('b', { textContent: title }), f?.hint ? el('small', { className: 'muted', textContent: f.hint }) : null, el('span', { className: 'grow' }),
        f ? tiBtn('trash', `Remove ${title}`, () => { delete o[key]; redraw(); }, 'icon danger') : null], body, 'dcard apps-feat'));
    };
    // dup(x): the copy inserted right below x (a Duplicate button per item when given).
    const list = (arr, add, card, dup, key) => el('div', { className: 'apps-list' }, ...arr.map((x, i) => !editing.has(x) && filled(x)
      ? el('div', { className: 'apps-item apps-lab', title: 'Click to edit', onclick: e => { if (e.target.closest('button')) return; editing.add(x); redraw(); } },
        el('div', { className: 'grow' }, featKids(o)[key][i]), tiBtn('trash', 'Remove', () => { arr.splice(i, 1); redraw(); }, 'icon danger'))
      : el('div', { className: 'apps-item' }, card(x), el('div', { className: 'apps-itemacts' },
        iconBtn('✓', 'Done', () => { if (filled(x)) { editing.delete(x); redraw(); } }, 'icon'),
        dup ? iconBtn('⧉', 'Duplicate (same settings, no name)', () => { const n = dup(x); editing.add(n); arr.splice(i + 1, 0, n); redraw(); }, 'icon') : null,
        tiBtn('trash', 'Remove', () => { arr.splice(i, 1); redraw(); }, 'icon danger')))),
    el('button', { className: 'linkbtn', textContent: '＋ Add', onclick: () => { fold(arr); const n = add(); editing.add(n); arr.push(n); redraw(); } }));
    const has = k => (base ? k in base : k in o);
    const svcCard = v => el('div', { className: 'apps-card' }, el('div', { className: 'drow' }, inp(v, 'name', { placeholder: 'Name (optional), e.g. Web server' }),
      inp(v, 'service', { className: 'mono', placeholder: 'Service name: nginx · com.acme.agent · W3SVC', required: true })), lbl('Only on', osSel(v, 'when')));
    const regCard = g => {
      const rowsBox = el('div', { className: 'apps-rows' });
      let from = null; // row being dragged; the order here is the order on the server's card
      const paint = () => rowsBox.replaceChildren(...(g.values ||= []).map((v, i) => {
        const expect = inp(v, 'expect', { className: 'mono', placeholder: 'Expected' }), op = sel(v, 'op', { '': 'Show only', exists: 'Warn if missing', eq: 'Warn unless =', ne: 'Warn if =',
          contains: 'Warn unless contains', regex: 'Warn unless matches regex', gte: 'Warn unless ≥', lte: 'Warn unless ≤' });
        const show = () => { expect.hidden = !v.op || v.op === 'exists'; };
        op.addEventListener('change', show); show();
        const grip = el('span', { className: 'apps-grip', textContent: '⠿', title: 'Drag to reorder' });
        const row = el('div', { className: 'drow' }, grip, inp(v, 'value', { className: 'mono', placeholder: 'Value name, or (Default)' }),
          inp(v, 'alias', { placeholder: 'Alias (optional)' }), op, expect,
          tiBtn('trash', 'Remove', () => { g.values.splice(i, 1); paint(); }, 'icon danger'));
        grip.onmousedown = () => { row.draggable = true; }; // only the grip drags, so text in the inputs stays selectable
        grip.onmouseup = () => { row.draggable = false; };
        row.ondragstart = e => { from = i; e.dataTransfer.effectAllowed = 'move'; };
        row.ondragend = () => { from = null; row.draggable = false; };
        row.ondragover = e => { if (from != null) e.preventDefault(); };
        row.ondrop = e => { e.preventDefault(); if (from == null) return; g.values.splice(i, 0, ...g.values.splice(from, 1)); from = null; paint(); };
        return row;
      }), el('button', { className: 'linkbtn', textContent: '＋ Value', onclick: () => { g.values.push({ value: '', alias: '', op: '', expect: '' }); paint(); } }));
      paint();
      return el('div', { className: 'apps-card' }, el('div', { className: 'drow' }, inp(g, 'name', { placeholder: 'Name (optional)' }),
        inp(g, 'key', { className: 'mono w2', placeholder: 'HKLM\\SOFTWARE\\Vendor\\App', required: true })), rowsBox,
      el('small', { className: 'muted', textContent: 'No values listed: all values and subkey names of the key are shown. HKCU is the hive of the SSH user.' }));
    };
    // One button per source; it unfolds that source's fields. A dot marks the filled ones.
    const verForm = (v, feat, what) => { // what: 'Name' or 'Version'
      for (const k of ['command', 'reg', 'file', 'url']) v[k] ||= [];
      const rx = `Regex (optional), e.g. ${what === 'Name' ? '^name=(.+)$' : '(\\d+(\\.\\d+)+)'}`;
      const note = text => el('small', { className: 'muted', textContent: text });
      const sources = {
        cmd: ['Command', () => [rows(v, 'command', `{app}/bin/myapp --${what.toLowerCase()}`, `+ ${what} command`, rx)]],
        reg: ['Registry', () => [rows(v, 'reg', 'Key path: HKLM\\SOFTWARE\\Vendor\\App', '+ Key path', rx, ['windows']),
          note(`Windows only. The ${what.toLowerCase()} is read from the key: its ${what === 'Name' ? 'DisplayName, ProductName or Name' : 'Version or DisplayVersion'} value, else one with “${what.toLowerCase()}” in its name. To pick a value yourself, end the path with its name.`)]],
        file: ['Conf file', () => [rows(v, 'file', '{app}/conf/app.conf', '+ File path', rx)]],
        url: ['URL', () => [rows(v, 'url', `http://localhost:8080/${what.toLowerCase()}`, '+ URL', rx), note('Read on the server.')]],
      };
      const filledSrc = verSources(v);
      const shownSrc = k => filledSrc[k] || openSecs.has(`${feat}:${k}`); // a source holding a value is always shown
      return el('div', { className: 'apps-ver' },
        el('div', { className: 'drow' }, ...Object.entries(sources).map(([k, [text]]) => el('button', {
          className: 'apps-src' + (shownSrc(k) ? ' on' : ''), textContent: `${shownSrc(k) ? '▾' : '▸'} ${text}${filledSrc[k] ? ' •' : ''}`,
          onclick: () => { openSecs[openSecs.has(`${feat}:${k}`) ? 'delete' : 'add'](`${feat}:${k}`); render(); } }))),
        ...Object.entries(sources).filter(([k]) => shownSrc(k)).map(([k, [text, body]]) => el('div', { className: 'apps-card' }, el('div', { className: 'drow' }, el('b', { textContent: text }), el('span', { className: 'grow' }),
          filledSrc[k] ? null : iconBtn('✓', 'Done', () => { openSecs.delete(`${feat}:${k}`); render(); }, 'icon')), ...body())),
        v.regex ? lbl('Regex over the HTTP check\'s body', inp(v, 'regex', { className: 'mono' })) : null,
        el('small', { className: 'muted', textContent: 'Each source takes its first row that fits the server\'s OS. With several sources, the first that answers wins, in this order.' }));
    };
    const out = [
      group('path', 'Application path', () => rows(o, 'path', '/opt/myapp', '+ Application path')),
      has('osName') && group('osName', 'Application name as listed in OS', () => el('div', {}, rows(o, 'osName', 'e.g. nginx', '+ Application name'),
        el('small', { className: 'muted', textContent: 'Exactly as the server\'s Inventory → Apps (or Packages) lists it, any case. Its version is used when no Version check is set.' }))),
      has('port') && group('port', 'TCP port', () => edLine('port', o.port, featKids(o).port, inp(o, 'port', { type: 'number', min: 1, max: 65535, className: 'num' }))),
      has('http') && group('http', 'HTTP check', () => edLine('http', o.http?.url, featKids(o).http, el('div', { className: 'drow' }, inp(o.http, 'url', { className: 'mono w2', placeholder: 'http://localhost:8080/health' }),
        inp(o.http, 'expectCode', { type: 'number', className: 'num', title: 'Expected status code' }),
        inp(o.http, 'expectBody', { className: 'mono', placeholder: 'body regex (optional)' })))),
      has('appName') && group('appName', 'Application name', () => verForm(o.appName, 'appName', 'Name')),
      has('version') && group('version', 'Version', () => verForm(o.version, 'version', 'Version')),
      has('logs') && group('logs', 'Logs', () => list(o.logs, () => ({ id: uid(), name: '', path: [], when: [], mode: 'load', alert: { pattern: '', level: 'error' } }), l => {
        l.alert ||= { pattern: '', level: 'error' };
        return el('div', { className: 'apps-card' }, el('div', { className: 'drow' }, inp(l, 'name', { placeholder: 'File name, e.g. server.log', required: true }),
          sel(l, 'mode', { none: 'None', load: 'Load on connect', tail: 'Tail on connect', record: 'Record in background' }),
          inp(l.alert, 'pattern', { className: 'mono', placeholder: 'Alert pattern, e.g. ERROR|FATAL' }),
          sel(l.alert, 'level', { info: 'info', warn: 'warn', error: 'error' })),
        rows(l, 'path', 'Logs folder, e.g. {app}/logs', '+ Logs folder'), lbl('Only on', osSel(l, 'when')));
      }, l => ({ ...structuredClone(l), id: uid(), name: '' }), 'logs')),
      has('processes') && group('processes', 'Processes', () => list(o.processes, () => ({ id: uid(), name: '', cmdMatch: '', when: [], min: 1 }), p =>
        el('div', { className: 'apps-card' }, el('div', { className: 'drow' }, inp(p, 'name', { placeholder: 'Name' }),
          inp(p, 'cmdMatch', { className: 'mono', placeholder: 'Command-line match, e.g. myapp-worker' }),
          lbl('min', inp(p, 'min', { type: 'number', min: 0, className: 'num' }))), lbl('Only on', osSel(p, 'when'))), undefined, 'processes')),
      has('services') && group('services', 'Services', () => list(o.services, () => ({ id: uid(), name: '', service: '', when: [] }), svcCard,
        v => ({ ...structuredClone(v), id: uid(), name: '' }), 'services')),
      has('registry') && group('registry', 'Registry (Windows)', () => list(o.registry, () => ({ id: uid(), name: '', key: '', values: [] }), regCard,
        g => ({ ...structuredClone(g), id: uid(), name: '' }), 'registry')),
    ].filter(Boolean);
    // Sections in the order the features were added (object key order: a newly added one lands at the bottom); path first.
    const order = Object.keys(base || o).filter(k => k !== 'path');
    out.sort((x, y) => (x.dataset.feat === 'path' ? -1 : y.dataset.feat === 'path' ? 1 : order.indexOf(x.dataset.feat) - order.indexOf(y.dataset.feat)));
    if (base) return out;
    const missing = Object.entries(APP_FEATS).filter(([k]) => !(k in o));
    return [...out, missing.length ? el('div', { className: 'dstepadd apps-addfeat' },
      el('span', { className: 'muted', textContent: out.length > 1 ? 'Add a feature:' : 'Add the first feature:' }),
      ...missing.map(([k, f]) => el('button', { title: f.hint || '', onclick: () => { o[k] = f.blank(); if (Array.isArray(o[k])) o[k].forEach(x => editing.add(x)); openSecs.add(k); redraw(); } }, el('span', { textContent: f.icon }), ` ${f.title}`))) : null];
  }
  // Drop empty rows / alerts before saving (the engine ignores them anyway).
  const clean = o => {
    const rowsOk = l => l?.filter(r => String(r.value).trim());
    if (o.path) o.path = rowsOk(o.path);
    for (const v of [o.appName, o.version]) {
      if (!v) continue;
      for (const k of ['command', 'reg', 'file', 'url']) { v[k] = rowsOk(v[k]) || []; if (!v[k].length && k !== 'command') delete v[k]; }
    }
    o.logs?.forEach(l => { l.path = rowsOk(l.path); if (!l.alert?.pattern) delete l.alert; });
    if (o.logs) o.logs = o.logs.filter(l => l.name || l.path.length);
    if (o.processes) o.processes = o.processes.filter(p => p.cmdMatch);
    if (o.services) o.services = o.services.filter(v => String(v.service || '').trim());
    if (o.registry) {
      o.registry = o.registry.filter(g => String(g.key || '').trim());
      o.registry.forEach(g => { g.values = (g.values || []).filter(v => String(v.value || '').trim()); });
    }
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
    persist({ ...doc, [kind]: doc[kind].filter(x => x.id !== item.id) });
  }
  const bar = (item, kind, extra) => el('div', { className: 'dhead' }, el('span', { className: 'grow' }), extra,
    el('button', { className: 'primary', textContent: 'Save', onclick: () => { if (!String(item.name).trim()) return toast('Give it a name.', true);
      if (((kind === 'types' ? item : item.overrides)?.logs || []).some(l => !String(l.name || '').trim())) return toast('Every log needs a name (a duplicated log starts without one).', true); clean(kind === 'types' ? item : item.overrides || {}); if (kind === 'types') pruneFeats(item);
      if (item.rules) { item.rules.names = (item.rules.names || []).filter(x => String(x.value || '').trim()); if (!item.rules.when?.length) delete item.rules.when; } persist(upsert(kind, item)); } }),
    el('button', { textContent: 'Cancel', onclick: () => { cur = null; render(); } }));

  // ---------- export / import ----------
  async function exportApps() {
    try { const p = await api.apps.exportFile(); if (p) toast(`Exported to ${p}`); } catch (e) { toast(cleanErr(e), true); }
  }
  async function importApps() {
    try {
      const r = await api.apps.importFile();
      if (!r) return;
      doc = { lists: [], ...r.doc }; render();
      toast(`Imported ${r.added} application${r.added === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} already here` : ''}.`);
    } catch (e) { toast(cleanErr(e), true); }
  }
  const fileBtns = () => [el('button', { textContent: 'Import…', title: 'Add applications from a file', onclick: importApps }),
    el('button', { textContent: 'Export…', title: 'Save all applications to a file (without their servers)', onclick: exportApps })];

  // ---------- render ----------
  function render() {
    const tabs = el('nav', { className: 'apps-tabs' }, ...Object.entries(APP_TABS).map(([k, t]) =>
      el('button', { className: 'apps-tab' + (k === tab ? ' on' : ''), textContent: t, onclick: () => { tab = k; cur = null; render(); } })));
    const body = cur ? typeEditor() : tab === 'apps' ? appsTab() : typesTab();
    root.replaceChildren(tabs, el('div', { className: 'apps-body' }, body));
  }
  const open = (kind, item) => { openSecs.clear(); if (!item.id) openSecs.add('head').add('path'); cur = { kind, item: kind === 'types' ? pruneFeats(structuredClone(item)) : structuredClone(item) }; render(); };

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
  const osB = w => el('span', { className: 'apps-osb' + (w?.length ? '' : ' all'), textContent: whenTxt(w) });
  const perOsEls = l => (l || []).filter(r => String(r.value).trim()).map(r => el('div', { className: 'apps-sline' }, osB(r.when), el('code', { textContent: r.value })));
  const line = (main, ...extra) => el('div', { className: 'apps-sline' }, typeof main === 'string' ? el('span', { textContent: main }) : main, ...extra.filter(Boolean));
  const badge = (t, cls = '') => el('span', { className: 'apps-sbadge ' + cls, textContent: t });
  const srcLines = v => [['', v?.command], ['registry', v?.reg], ['conf file', v?.file], ['URL', v?.url]].flatMap(([kind, l]) =>
    (l || []).filter(r => String(r.value).trim()).map(r => line(osB(r.when), kind ? badge(kind) : null, el('code', { textContent: r.value }), r.regex ? badge(`/${r.regex}/`) : null)))
    .concat(v?.regex ? [line(badge(`/${v.regex}/`))] : []);
  // Content of each feature as a list of lines (logs / processes / services: one per item, same order as the data).
  const featKids = c => ({
    path: perOsEls(c.path), osName: perOsEls(c.osName),
    port: c.port ? [line(el('code', { textContent: `localhost:${c.port}` }))] : [],
    http: c.http?.url ? [line(el('code', { textContent: c.http.url })), line(badge(`expect ${c.http.expectCode || 200}`, 'ok'), c.http.expectBody && badge(`/${c.http.expectBody}/`))] : [],
    appName: srcLines(c.appName), version: srcLines(c.version),
    logs: (c.logs || []).map(l => line(el('b', { textContent: l.name || '(no name)' }), badge({ load: 'load', tail: '● tail', record: '⏺ record', none: 'off' }[l.mode || 'none'], l.mode),
      l.alert?.pattern && badge(`🔔 /${l.alert.pattern}/`, l.alert.level), l.when?.length ? osB(l.when) : null)),
    processes: (c.processes || []).map(x => line(el('b', { textContent: x.name || x.cmdMatch }), badge(`≥ ${x.min ?? 1}`), x.when?.length ? osB(x.when) : null)),
    registry: (c.registry || []).map(g => line(el('b', { textContent: g.name || g.key }), g.name ? el('code', { textContent: g.key }) : null,
      badge(g.values?.length ? g.values.map(v => v.alias || v.value).join(', ') : 'all'), g.values?.some(v => v.op) ? badge('🔔 check', 'warn') : null)),
    services: (c.services || []).map(v => line(el('b', { textContent: v.name || v.service }), v.name ? el('code', { textContent: v.service }) : null, v.when?.length ? osB(v.when) : null)),
  });
  // Section card (no folding: rows/lines inside show as labels and open one at a time).
  const foldable = (key, head, body, cls) => el('section', { className: cls }, el('header', { className: 'apps-fh' }, ...head), body ? body() : null);
  // A single-value line: a label (click → edit just this line) unless empty or opened; ✓ turns it back. openSecs holds the opened line keys.
  const edLine = (key, has, label, edit) => !openSecs.has(key) && has
    ? el('div', { className: 'apps-row apps-lab', title: 'Click to edit', onclick: e => { if (e.target.closest('button')) return; openSecs.add(key); render(); } }, ...label.filter(Boolean))
    : el('div', { className: 'apps-row apps-edl' }, edit, iconBtn('✓', 'Done', () => { openSecs.delete(key); render(); }, 'icon'));
  function summary(c) {
    const K = featKids(c);
    const tile = (icon, title, kids, wide) => (kids.length ? el('div', { className: 'apps-stile' + (wide ? ' wide' : '') },
      el('header', {}, el('span', { className: 'apps-ficon', textContent: icon }), el('b', { textContent: title }), el('small', { textContent: kids.length > 1 ? String(kids.length) : '' })), ...kids) : null);
    const tiles = [
      tile('📁', 'Application path', K.path, true), tile('📦', 'Installed name', K.osName), tile('🔌', 'TCP port', K.port), tile('🌐', 'HTTP check', K.http),
      tile('🔤', 'Application name', K.appName), tile('🏷', 'Version', K.version), tile('📄', 'Logs', K.logs, true), tile('⚙️', 'Processes', K.processes), tile('🛎', 'Services', K.services), tile('🗝', 'Registry', K.registry, true),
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
  const srvHit = s => !ui.q || [s.name, s.host, s.username, groupText(s), s.details, ...tagsOf(s)].join(' ').toLowerCase().includes(ui.q);
  const UNG = '\u0000';
  const grpOf = s => (s.group ? s.group : UNG);
  const grpsOf = list => [...groupTree([...new Set(list.map(s => s.group).filter(Boolean))], envs.parents), ...(list.some(s => !s.group) ? [UNG] : [])]; // their groups in tree order

  function appsTab() {
    const appHit = a => !ui.q || a.name.toLowerCase().includes(ui.q);
    const srvOf = a => idsOf(a).map(id => servers.find(s => s.id === id)).filter(Boolean);
    const shownSrv = a => srvOf(a).filter(s => stateOk(s) && (appHit(a) || srvHit(s)));
    const list = doc.types.filter(a => appHit(a) || (ui.q && srvOf(a).some(srvHit))).sort((x, y) => x.name.localeCompare(y.name));
    if (!list.some(a => a.id === ui.app)) ui.app = list[0]?.id || null;
    const a = list.find(x => x.id === ui.app);
    const mine = a ? shownSrv(a) : [];
    const envIds = envs.list.map(e => e.id).filter(id => mine.some(s => envOfServer(s) === id));
    if (!envIds.includes(ui.env)) ui.env = envIds[0] || null;
    const inEnv = mine.filter(s => envOfServer(s) === ui.env);
    const grps = grpsOf(inEnv), inGrpOf = g => inEnv.filter(s => under(g).includes(grpOf(s))); // with its subgroups' servers
    if (!grps.includes(ui.group)) ui.group = grps[0] ?? null;
    const inGrp = (ui.group == null ? [] : inGrpOf(ui.group)).sort((x, y) => x.name.localeCompare(y.name));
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
    () => { ui.app = x.id; ui.env = ui.group = null; render(); }, `${srvOf(x).length} servers`));
    const col2 = envIds.map(id => { const e = envs.list.find(x => x.id === id), ids = mine.filter(s => envOfServer(s) === id).map(s => s.id);
      return item('envit' + (id === ui.env ? ' on' : ''), [el('span', { className: 'dot', style: `background:${e.color || 'var(--muted)'}` }),
        el('span', { className: 'g', textContent: `${envIcon(e)} ${e.name}` }), el('small', { className: 'cnt', textContent: String(ids.length) }),
        el('span', { className: 'chev', textContent: '›' }), acts(iconBtn('✕', `Remove the ${ids.length} servers in ${e.name} from ${a.name}`, () => drop(ids), 'icon danger'))],
      () => { ui.env = id; ui.group = null; render(); }); });
    const col3 = grps.map(g => { const ids = inGrpOf(g).map(s => s.id), name = g === UNG ? 'Ungrouped' : g;
      const row = tintGroup(item('grpit' + (g === ui.group ? ' on' : '') + (g === UNG ? ' muted' : ''), [el('span', { className: 'gico', textContent: g === UNG ? '▢' : '▣' }),
        el('span', { className: 'g', textContent: name }), el('small', { className: 'cnt', textContent: String(ids.length) }), el('span', { className: 'chev', textContent: '›' }),
        acts(iconBtn('✕', `Remove the ${ids.length} servers in ${name} from ${a.name}`, () => drop(ids), 'icon danger'))],
      () => { ui.group = g; render(); }), g === UNG ? '' : g);
      if (above(g).length) row.style.paddingLeft = `${8 + above(g).length * 18}px`;
      return row; });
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
      el('div', { className: 'dhead' }, q, st, el('span', { className: 'grow' }), ...fileBtns(),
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
    const hit = s => !q || [s.name, s.host, s.username, groupText(s), s.details, ...tagsOf(s)].join(' ').toLowerCase().includes(q);
    const paint = () => {
      // Only the environment picked in the main Environments switcher (All = every one).
      const envNodes = envs.list.filter(e => curEnv === 'all' || e.id === curEnv).map(e => {
        const inE = ssh.filter(s => envOfServer(s) === e.id && hit(s));
        if (!inE.length) return null;
        const envTint = sm => { sm.classList.add('gc', 'genv'); if (e.color) sm.style.setProperty('--gc', e.color); else sm.classList.add('enone'); }; // no color: striped mark
        return det('e:' + e.id, tri(inE.map(s => s.id), el('span', { textContent: `${envIcon(e)} ${e.name}` })), grpsOf(inE).filter(g => !envs.parents[g]).map(function node(g) {
          const inG = inE.filter(s => under(g).includes(grpOf(s))).sort((x, y) => x.name.localeCompare(y.name));
          return el('div', { className: 'apps-pgrp' }, det('g:' + e.id + g, tri(inG.map(s => s.id), el('span', { className: 'apps-gname', textContent: g === UNG ? 'Ungrouped' : g })),
            [...subGroups(g, envs.parents).filter(k => inE.some(s => under(k).includes(grpOf(s)))).map(node), ...inG.filter(s => grpOf(s) === g).map(s => el('label', { className: 'bcitem row' }, el('input', { type: 'checkbox', checked: sel.has(s.id), onchange: ev => { sel[ev.target.checked ? 'add' : 'delete'](s.id); paint(); } }),
              el('b', { textContent: s.name }), el('small', { className: 'mono', textContent: `${s.username || ''}@${s.host}` })))], sm => { tintGroup(sm, g === UNG ? '' : g); if (!sm.classList.contains('gc')) sm.classList.add('gc', 'gnone'); })); // no color: a neutral mark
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
    return el('div', {}, el('div', { className: 'dhead' }, el('button', { className: 'primary', textContent: '＋ New application', onclick: () => open('types', blankType()) }), el('span', { className: 'grow' }), ...fileBtns()),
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
        ...names.slice(0, 12).map(n => el('span', { className: 'apps-sbadge', textContent: n })), ...(names.length > 12 ? [el('small', { className: 'muted', textContent: `+${names.length - 12} more` })] : []));
    }).catch(() => {});
    const nameRows = el('div', { className: 'apps-rlist' });
    const paintNames = () => nameRows.replaceChildren(...r.names.map((x, i) => !editing.has(x) && filled(x)
      ? el('div', { className: 'apps-row apps-lab', title: 'Click to edit', onclick: () => { editing.add(x); paintNames(); } }, badge(x.mode === 'exact' ? 'Exact name' : 'Name contains'), el('code', { textContent: x.value }))
      : el('div', { className: 'apps-row' },
      sel(x, 'mode', { contains: 'Name contains', exact: 'Exact name' }), inp(x, 'value', { placeholder: 'e.g. web-' }),
      iconBtn('✓', 'Done', () => { if (filled(x)) { editing.delete(x); paintNames(); } }, 'icon'),
      tiBtn('trash', 'Remove', () => { r.names.splice(i, 1); paintNames(); refresh(); }, 'icon danger'))),
    el('button', { className: 'linkbtn', textContent: '+ Name rule', onclick: () => { fold(r.names); const n = { mode: 'contains', value: '' }; editing.add(n); r.names.push(n); paintNames(); } }));
    paintNames();
    nameRows.addEventListener('input', refresh); nameRows.addEventListener('change', refresh);
    const ips = el('textarea', { className: 'mono', rows: 3, placeholder: '10.0.0.5\n10.0.0.0/24\n10.0.0.10-10.0.0.40', value: r.ips.join('\n') });
    ips.oninput = () => { r.ips = ips.value.split(/[\n,]+/).map(x => x.trim()).filter(Boolean); refresh(); };
    const os = osSel(r, 'when');
    os.addEventListener('click', () => setTimeout(refresh, 0)); // chips added / removed
    refresh();

    const headSum = () => el('div', { className: 'apps-fsum' }, el('b', { textContent: t.name || '(no name)' }), badge(`⏱ every ${t.intervalSec || 300}s`),
      badge(`${ownIds(t).length} server${ownIds(t).length === 1 ? '' : 's'} by hand`));
    return el('div', { className: 'deditor' }, bar(t, 'types'),
      foldable('head', [el('span', { className: 'apps-ficon', textContent: '🧩' }), el('b', { textContent: 'Application' })], () => el('div', { className: 'apps-fbody' }, edLine('head', t.name, [...headSum().children], el('div', { className: 'drow' }, lbl('Name', inp(t, 'name', { placeholder: 'e.g. Java service' })),
        lbl('Check every (s)', inp(t, 'intervalSec', { type: 'number', min: 10, className: 'num' })))),
        el('small', { className: 'muted', textContent: `${ownIds(t).length} servers picked by hand: add or remove them in Application - Servers (＋ Add servers).` })), 'dcard'),
      ...fields(t, null, render),
      foldable('rules', [el('span', { className: 'apps-ficon', textContent: '🎯' }), el('b', { textContent: 'Assign servers automatically' }),
        el('small', { className: 'muted', textContent: 'every filled criterion must match; any line inside one may' })], () => el('div', { className: 'apps-fbody' },
        lbl('OS type', os), el('div', { className: 'apps-f' }, el('small', { className: 'muted', textContent: 'Server name' }), nameRows),
        edLine('ips', r.ips.length, [el('small', { className: 'muted', textContent: 'IP' }), ...r.ips.map(x => el('code', { textContent: x }))],
          lbl('IP — one per line: an address, a CIDR (10.0.0.0/24) or a range (10.0.0.10-10.0.0.40)', ips)), preview), 'dcard apps-feat'));
  }

  let paintQueued = false;
  api.apps.onStatus(({ serverId, appId, info }) => {
    const s = servers.find(x => x.id === serverId);
    if (s) (s.appInfo ||= {})[appId] = info;
    if (!cur && tab === 'apps' && !paintQueued) { paintQueued = true; requestAnimationFrame(() => { paintQueued = false; if (!cur && tab === 'apps') render(); }); } // one repaint per frame, not per server
  });
  load();
  return { reload: load };
}
