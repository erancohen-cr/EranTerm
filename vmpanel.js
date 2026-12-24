/* global api, el, $, ask, toast, cleanErr, envs, users, servers, curEnv, inEnv, envOfServer, envIcon, iconBtn, tiSvg, tiBtn, chev, editServer, connectServer, vcCsv, vcTaskView, multiSelect */
// Home → vCenter: the "VMs and Templates" tree (vCenter → datacenter → folders → VMs), drawn like All Servers.
// The API work is in main (vcenter.js).
const VC_POWER = { POWERED_ON: 'Powered on', POWERED_OFF: 'Powered off', SUSPENDED: 'Suspended' };
const VC_DOT = { POWERED_ON: 'up', POWERED_OFF: 'down', SUSPENDED: 'none' };
const VC_ACTIONS = { // id: [menu label, confirmation text (none: run at once), red button]
  start: ['Power on'],
  shutdown: ['Shut down guest OS', 'The guest operating system is asked to shut down.'],
  reboot: ['Restart guest OS', 'The guest operating system is asked to restart.'],
  suspend: ['Suspend', 'The virtual machine is paused and its memory saved.'],
  reset: ['Reset', 'Like pressing the reset button: unsaved data in the guest is lost.', true],
  stop: ['Power off', 'Like pulling the power cable: unsaved data in the guest is lost.', true],
};
const vcSize = v => [v.cpu != null && `${v.cpu} vCPU`, v.memMB != null && `${+(v.memMB / 1024).toFixed(1)} GB`].filter(Boolean).join(' · ');
const vcAll = node => [...node.vms, ...node.folders.flatMap(vcAll)];

function initVcenter(root) {
  const q = s => root.querySelector(s);
  const dlg = $('#vcDlg'), form = $('#vcForm'), panel = $('#vcPanel');
  let list = [], sel = null; // sel: { vcId, vm } shown in the side panel
  const data = new Map(); // vCenter id -> { key, tree, error, loading }
  const stored = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* not remembered */ } };
  const folded = new Set(stored('vcFolded', []));
  let view = stored('vcView', 'tree');
  const picked = new Set(); // multi-select: 'vCenter id/VM id', one vCenter at a time
  let anchor = null;
  const keyOf = (vc, v) => `${vc.id}/${v.id}`;

  // Runs on every home repaint, so a vCenter is asked again only when its saved record changed.
  async function load() {
    list = (await api.vcenter.list()).filter(inEnv);
    for (const vc of list) if (data.get(vc.id)?.key !== JSON.stringify(vc)) data.delete(vc.id);
    paint();
  }
  // Signs in and reads the tree; what is on screen stays until the new one arrives.
  async function fetchTree(vc) {
    const d = { key: JSON.stringify(vc), tree: data.get(vc.id)?.tree, loading: true };
    data.set(vc.id, d);
    try { d.tree = await api.vcenter.tree(vc.id); } catch (e) { d.error = cleanErr(e); d.tree = null; }
    d.loading = false;
    if (data.get(vc.id) === d) paint(); // not replaced by a newer load
  }
  const reload = vc => { fetchTree(vc); paint(); };

  const toggle = key => { folded[folded.has(key) ? 'delete' : 'add'](key); store('vcFolded', [...folded]); paint(); };
  const counts = vms => {
    const on = vms.filter(v => v.power === 'POWERED_ON').length;
    return el('span', { className: 'updown' }, el('span', { className: 'on', textContent: `● ${on}` }), el('span', { className: 'off', textContent: `● ${vms.length - on}` }));
  };
  const amount = n => `${n} VM${n === 1 ? '' : 's'}`;

  function paint() {
    if (root.hidden) return;
    const text = q('.vcFilter').value.trim().toLowerCase(), power = q('.vcPower').value, filtering = !!(text || power);
    const match = (v, inside) => (inside || v.name.toLowerCase().includes(text)) && (!power || v.power === power);
    const rows = [], shownVms = [];
    const walk = (vc, node, depth, inside, out) => { // inside: a parent folder matched the search
      const hit = inside || (!!text && node.name.toLowerCase().includes(text));
      const below = [];
      for (const f of node.folders.slice().sort(byName)) walk(vc, f, depth + 1, hit, below);
      const own = node.vms.filter(v => match(v, hit)).sort(byName);
      if (filtering && !own.length && !below.length) return;
      const key = `${vc.id}/${node.id}`, shut = !text && folded.has(key), all = vcAll(node);
      const tr = el('tr', { className: 'grprow' + (shut ? ' shut' : '') + (depth ? ' sub' : ''), onclick: () => toggle(key) },
        el('td', { colSpan: view === 'tree' ? 6 : 5 }, chev(shut), el('span', { className: 'fico' }, tiSvg(depth ? 'folder' : 'columns')),
          el('b', { textContent: node.name, title: depth ? 'Folder' : 'Datacenter' }),
          el('small', { className: 'muted gn', textContent: amount(all.length) }), counts(all)));
      tr.style.setProperty('--d', depth);
      if (depth) tr.oncontextmenu = e => { e.preventDefault(); folderMenu(vc, node); };
      out.push(tr);
      shownVms.push(...own);
      if (!shut) out.push(...below, ...own.map(v => vmRow(vc, v, depth)));
    };
    for (const vc of list) {
      const d = data.get(vc.id), shut = !text && folded.has(vc.id);
      if (!shut && !d) { fetchTree(vc); return paint(); }
      const body = [];
      if (d?.tree) for (const dc of d.tree.slice().sort(byName)) walk(vc, dc, 0, !!text && vc.name.toLowerCase().includes(text), body);
      const all = d?.tree ? d.tree.flatMap(vcAll) : null;
      const tr = el('tr', { className: 'envtr' + (shut ? ' shut' : ''), onclick: () => toggle(vc.id), oncontextmenu: e => { e.preventDefault(); vcMenu(vc); } },
        el('td', { colSpan: view === 'tree' ? 6 : 5 }, chev(shut), el('span', { className: 'ebar' }), el('b', { textContent: vc.name, title: vc.host }),
          el('small', { className: d?.error ? 'vcErr' : 'muted', textContent: d?.error || (d?.loading ? `loading from ${vc.host}…` : all ? amount(all.length) : '') }),
          all ? counts(all) : null,
          el('span', { className: 'gacts' },
            iconBtn('⟳', `Refresh ${vc.name}`, () => reload(vc)),
            tiBtn('edit', 'Edit vCenter', () => edit(vc)),
            tiBtn('trash', 'Remove vCenter', () => remove(vc), 'icon danger'))));
      tr.style.setProperty('--ec', 'var(--accent)');
      rows.push(tr);
      if (!shut) rows.push(...body);
    }
    const deepest = Math.max(0, ...rows.filter(r => r.classList.contains('srow')).map(r => +r.style.getPropertyValue('--d')));
    for (const r of rows) r.style.setProperty('--dmax', deepest);
    const shownKeys = new Set(rows.map(r => r.dataset.vm)); // what is filtered or folded away is no longer picked
    for (const k of picked) if (!shownKeys.has(k)) picked.delete(k);
    const table = q('#vcTable');
    table.classList.toggle('tree', view === 'tree');
    table.classList.toggle('nested', view === 'tree');
    for (const b of root.querySelectorAll('.vcView')) b.classList.toggle('on', b.dataset.v === view);
    q('#vcRows').replaceChildren(...rows);
    q('.vcCount').textContent = amount(shownVms.length);
    q('.vcEmpty').hidden = list.length > 0;
    table.hidden = !list.length;
    syncTasks();
    paintPanel();
    paintJob();
  }

  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const isSel = (vc, v) => sel?.vcId === vc.id && sel.vm.id === v.id;

  function vmRow(vc, v, depth) {
    const on = v.power === 'POWERED_ON';
    const tr = el('tr', { className: 'srow' + (isSel(vc, v) || picked.has(keyOf(vc, v)) ? ' sel' : '') },
      el('td', { className: 'state' }, el('span', { className: `av ${VC_DOT[v.power] || 'none'}`, title: VC_POWER[v.power] || v.power })),
      el('td', { className: 'sname' }, el('span', { className: 'vcdot' }, el('span', { className: `av ${VC_DOT[v.power] || 'none'}`, title: VC_POWER[v.power] || v.power })),
        el('span', { className: 'sico' }, tiSvg('device-desktop')), el('b', { textContent: v.name }),
        el('small', { className: 'ip mono', textContent: vcSize(v) })),
      el('td', { textContent: VC_POWER[v.power] || v.power }),
      el('td', { textContent: v.cpu ?? '' }),
      el('td', { textContent: v.memMB == null ? '' : `${+(v.memMB / 1024).toFixed(1)} GB` }),
      el('td', { className: 'r actions' },
        ...(on ? [iconBtn('⟳', VC_ACTIONS.reboot[0], () => run(vc, v, 'reboot')), iconBtn('⏻', VC_ACTIONS.shutdown[0], () => run(vc, v, 'shutdown'))] : []),
        tiBtn('plus', 'Add as server', () => asServer(vc, v, false)),
        on ? iconBtn('▶ Connect', 'Connect to the server with this address, or add it', () => asServer(vc, v, true), 'primary conn')
          : iconBtn('⏻ Power on', VC_ACTIONS.start[0], () => run(vc, v, 'start'), 'conn')));
    tr.style.setProperty('--d', depth);
    tr.dataset.vm = keyOf(vc, v);
    tr.onmousedown = e => { if (e.shiftKey) e.preventDefault(); }; // no text highlight on a range
    tr.onclick = e => {
      if (e.target.closest('button')) return;
      const key = keyOf(vc, v);
      if (e.metaKey || e.ctrlKey || e.shiftKey) {
        if (!picked.size && sel) picked.add(anchor = `${sel.vcId}/${sel.vm.id}`);
        sel = null;
        anchor = multiSelect(picked, e, [...root.querySelectorAll('#vcRows .srow')].map(r => r.dataset.vm), key, anchor);
        for (const k of picked) if (!k.startsWith(`${vc.id}/`)) picked.delete(k);
      } else {
        picked.clear();
        anchor = key;
        sel = isSel(vc, v) ? null : { vcId: vc.id, vm: v };
      }
      paint();
    };
    tr.ondblclick = e => { if (!e.target.closest('button') && !(e.metaKey || e.ctrlKey || e.shiftKey) && on) asServer(vc, v, true); };
    tr.oncontextmenu = e => {
      e.preventDefault();
      if (picked.size > 1 && picked.has(keyOf(vc, v))) return selectionMenu(vc);
      if (picked.size) { picked.clear(); paint(); }
      vmMenu(vc, v);
    };
    return tr;
  }

  async function vmMenu(vc, v) {
    const on = v.power === 'POWERED_ON', off = v.power === 'POWERED_OFF';
    const can = { start: !on, shutdown: on, reboot: on, suspend: on, reset: on, stop: !off };
    const pick = await api.menu([
      { id: 'connect', label: 'Connect', enabled: on },
      { sep: true },
      { id: 'add', label: 'Add as server…' },
      { sep: true },
      ...Object.entries(VC_ACTIONS).map(([id, [label]]) => ({ id, label, enabled: can[id] })),
      { sep: true },
      { id: 'host', label: 'Rename hostname…', enabled: on },
      { sep: true },
      { id: 'snap', label: 'Take snapshot…' },
      { id: 'snaps', label: 'Snapshot list…' },
      { sep: true },
      { id: 'clone', label: `Clone VM ${v.name}` },
      { id: 'multi', label: 'Multi clone VM…' },
    ]);
    if (pick === 'connect' || pick === 'add') asServer(vc, v, pick === 'connect');
    else if (pick === 'snap') takeSnapshot(vc, [v], v.name);
    else if (pick === 'snaps') snapshotList(vc, v);
    else if (pick === 'host') renameHosts(vc, [v]);
    else if (pick === 'clone') cloneOne(vc, v);
    else if (pick === 'multi') multiClone(vc, v);
    else if (pick) run(vc, v, pick);
  }
  const vcMenu = async vc => ({ reload: () => reload(vc), edit: () => edit(vc), del: () => remove(vc) })[await api.menu([
    { id: 'reload', label: 'Refresh' }, { id: 'edit', label: 'Edit vCenter…' }, { id: 'del', label: 'Remove vCenter…' },
  ])]?.();

  async function run(vc, v, action) {
    const [label, warning, danger] = VC_ACTIONS[action];
    if (warning && !await ask({ title: `${label}: ${v.name}?`, body: warning, ok: label, danger: !!danger })) return;
    try {
      await api.vcenter.power(vc.id, v.id, v.name, action);
      toast(`${label}: ${v.name} sent`);
      sel = null;
      paint();
      // ponytail: one reload shortly after; a slow guest shutdown needs Refresh. Poll the VM if that annoys.
      setTimeout(() => reload(vc), 2000);
    } catch (e) { toast(cleanErr(e)); }
  }

  // ---------- folders and snapshots ----------
  // Which VMs a folder action applies to, by power state.
  const APPLIES = {
    start: v => v.power !== 'POWERED_ON', stop: v => v.power !== 'POWERED_OFF', suspend: v => v.power === 'POWERED_ON',
    reset: v => v.power === 'POWERED_ON', shutdown: v => v.power === 'POWERED_ON', reboot: v => v.power === 'POWERED_ON',
  };
  const names = vms => vms.slice(0, 8).map(v => v.name).join(', ') + (vms.length > 8 ? ` and ${vms.length - 8} more` : '');

  // Runs one action on the VMs, says how it went, and reads the tree again. → true when all succeeded
  async function bulk(vc, vms, opts, label) {
    toast(`${label}: started on ${amount(vms.length)}`);
    try {
      const failed = (await api.vcenter.bulk(vc.id, vms.map(v => ({ id: v.id, name: v.name, newName: v.newName })), opts)).filter(r => r.error);
      if (!failed.length) toast(`${label}: done`);
      else await ask({ title: `${label}: ${failed.length} of ${vms.length} failed`, body: failed.map(r => `${r.name}: ${r.error}`), ok: 'Close' });
      return !failed.length;
    } catch (e) { toast(cleanErr(e)); return false; } finally { reload(vc); }
  }

  const folderMenu = (vc, node) => manyMenu(vc, vcAll(node), {
    where: `in ${node.name}`, what: `folder ${node.name}`, folder: node.name,
    csv: () => exportVms(`vms_${node.name}`, vmLines(vc, node, pathOf(vc, node))),
  });
  // The same menu for the picked VMs.
  function selectionMenu(vc) {
    const chosen = v => picked.has(keyOf(vc, v)), dcs = data.get(vc.id)?.tree || [], vms = dcs.flatMap(vcAll).filter(chosen);
    return manyMenu(vc, vms, {
      where: 'selected', what: amount(vms.length), folder: 'the selection',
      csv: () => exportVms('vms_selected', dcs.flatMap(dc => vmLines(vc, dc, dc.name, chosen))),
    });
  }
  async function manyMenu(vc, vms, { where, what, folder, csv }) {
    const pickable = id => ({ id, label: VC_ACTIONS[id][0], enabled: vms.some(APPLIES[id]) });
    const pick = await api.menu([
      ...['start', 'stop', 'suspend', 'reset'].map(pickable),
      { sep: true },
      ...['shutdown', 'reboot'].map(pickable),
      { sep: true },
      { id: 'snap', label: 'Take snapshot…', enabled: vms.length > 0 },
      { id: 'revertLast', label: 'Roll back to last snapshot (all VMs)', enabled: vms.length > 0 },
      { sep: true },
      { id: 'host', label: 'Rename hostnames…', enabled: vms.some(APPLIES.reboot) },
      { sep: true },
      { id: 'csv', label: 'Export to CSV' },
    ]);
    if (!pick) return;
    if (pick === 'snap') return takeSnapshot(vc, vms, what);
    if (pick === 'host') return renameHosts(vc, vms.filter(APPLIES.reboot), folder);
    if (pick === 'csv') return csv();
    const targets = pick === 'revertLast' ? vms : vms.filter(APPLIES[pick]);
    const label = pick === 'revertLast' ? 'Roll back to last snapshot' : VC_ACTIONS[pick][0];
    const warning = pick === 'revertLast' ? 'Everything changed since each VM\'s current snapshot is lost.' : VC_ACTIONS[pick][1];
    if (!await ask({
      title: `${label}: ${amount(targets.length)} ${where}?`, body: [names(targets), ...(warning ? [warning] : [])],
      ok: label, danger: pick !== 'start',
    })) return;
    bulk(vc, targets, { action: pick }, label);
  }

  // The name / description / memory form. → the values, or null when cancelled
  function snapshotForm(title, values, withMemory) {
    const dlg = $('#vcSnapDlg'), form = $('#vcSnapForm'), f = form.elements;
    form.reset();
    form.querySelector('h3').textContent = title;
    form.querySelector('.vc-mem').hidden = !withMemory;
    f.name.value = values.name || '';
    f.description.value = values.description || '';
    dlg.returnValue = '';
    dlg.showModal();
    return new Promise(res => {
      form.onsubmit = e => { e.preventDefault(); dlg.close('ok'); };
      form.querySelector('.vcCancel').onclick = () => dlg.close();
      dlg.addEventListener('close', () => res(dlg.returnValue === 'ok' && f.name.value.trim()
        ? { name: f.name.value.trim(), description: f.description.value, memory: f.memory.checked } : null), { once: true });
    });
  }

  async function takeSnapshot(vc, vms, what) {
    const values = await snapshotForm(`Take snapshot of ${what}`, { name: `snapshot ${new Date().toLocaleString()}` }, true);
    return values ? bulk(vc, vms, { action: 'take', ...values }, 'Take snapshot') : false;
  }

  async function snapshotList(vc, v) {
    const dlg = $('#vcSnapsDlg'), msg = dlg.querySelector('.vcmsg'), body = dlg.querySelector('tbody'), delAll = dlg.querySelector('.vcDelAll');
    dlg.querySelector('h3').textContent = `Snapshots of ${v.name}`;
    const load_ = async () => {
      body.replaceChildren();
      delAll.disabled = true;
      msg.textContent = 'Loading…';
      try {
        const got = await api.vcenter.snapshots(vc.id, v.id);
        msg.textContent = got.length ? '' : 'No snapshots.';
        delAll.disabled = !got.length;
        body.replaceChildren(...got.map(s => row(s)));
      } catch (e) { msg.textContent = cleanErr(e); }
    };
    const act = async (opts, label) => {
      msg.textContent = `${label}…`;
      for (const b of dlg.querySelectorAll('button:not(.vcCancel)')) b.disabled = true;
      await bulk(vc, [v], opts, label);
      for (const b of dlg.querySelectorAll('button')) b.disabled = false;
      if (dlg.open) load_();
    };
    const confirm = async (title, warning, ok, opts) => { if (await ask({ title, body: warning, ok, danger: true })) act(opts, ok); };
    const button = (textContent, fn) => el('button', { type: 'button', className: 'sm', textContent, onclick: fn });
    const row = s => {
      const tr = el('tr', {},
        el('td', {}, el('b', { textContent: s.name }), s.current ? el('small', { className: 'muted', textContent: ' (current)' }) : null,
          s.description ? el('div', { className: 'muted', textContent: s.description }) : null),
        el('td', { className: 'muted', textContent: `${new Date(s.created).toLocaleString()}${s.memory ? ' · with memory' : ''}` }),
        el('td', { className: 'r' },
          button('Revert', () => confirm(`Revert ${v.name} to ${s.name}?`, 'Everything changed since that snapshot is lost.', 'Revert', { action: 'revert', snapshot: s.id })),
          button('Edit', async () => {
            const values = await snapshotForm('Edit snapshot', s, false);
            if (values) act({ action: 'edit', snapshot: s.id, name: values.name, description: values.description }, 'Edit snapshot');
          }),
          button('Delete', () => confirm(`Delete snapshot ${s.name}?`, 'Its changes are merged into the disk. Snapshots taken after it are kept.', 'Delete', { action: 'delete', snapshot: s.id }))));
      tr.style.setProperty('--d', s.depth);
      return tr;
    };
    delAll.onclick = () => confirm(`Delete all snapshots of ${v.name}?`, 'All changes are merged into the disk. You can no longer revert.', 'Delete all', { action: 'deleteAll' });
    dlg.querySelector('.vcTake').onclick = async () => { if (await takeSnapshot(vc, [v], v.name) && dlg.open) load_(); };
    dlg.querySelector('.vcCancel').onclick = () => dlg.close();
    dlg.showModal();
    load_();
  }

  // ---------- guest hostname ----------
  const asHostname = name => name.replace(/[^a-zA-Z0-9-]+/g, '-').slice(0, 63).replace(/^-+|-+$/g, '');
  // One VM: a single field. A folder: a table of VM → new name. folder: its name, when this is a folder action.
  function renameHosts(vc, vms, folder) {
    const dlg = $('#vcHostDlg'), form = $('#vcHostForm'), f = form.elements, many = folder !== undefined;
    const err = form.querySelector('.vcErr'), body = form.querySelector('tbody');
    form.reset();
    err.textContent = '';
    form.querySelector('h3').textContent = many ? `Rename hostnames: ${amount(vms.length)} powered on in ${folder}` : `Rename hostname of ${vms[0].name}`;
    form.querySelector('.vch-one').hidden = many;
    form.querySelector('.vch-many').hidden = !many;
    f.hostname.value = asHostname(vms[0].name);
    const inputs = many ? vms.map(v => el('input', { value: asHostname(v.name), maxLength: 63, spellcheck: false, ariaLabel: `New hostname of ${v.name}` })) : [];
    body.replaceChildren(...inputs.map((input, i) => el('tr', {}, el('td', { textContent: vms[i].name }), el('td', {}, input))));
    form.querySelector('.vcFill').onclick = () => inputs.forEach((input, i) => { input.value = `${f.prefix.value.trim()}${i + 1}`; });
    form.querySelector('.vcCancel').onclick = () => dlg.close();
    form.onsubmit = async e => {
      e.preventDefault();
      const items = vms.map((v, i) => ({ id: v.id, name: v.name, newName: (many ? inputs[i] : f.hostname).value.trim() }));
      const bad = items.find(x => !/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(x.newName));
      if (bad) { err.textContent = `${bad.name}: use letters, digits and “-” only.`; return; }
      if (new Set(items.map(x => x.newName.toLowerCase())).size < items.length) { err.textContent = 'Two VMs have the same new hostname.'; return; }
      const opts = { action: 'rename', user: f.user.value, password: f.password.value, restart: f.restart.checked };
      dlg.close();
      f.password.value = '';
      await bulk(vc, items, opts, 'Rename hostname');
    };
    dlg.showModal();
  }

  // ---------- CSV ----------
  // The VMs under a node, subfolders included, with the folder path of each.
  const vmLines = (vc, node, path, keep = () => true) => [
    ...node.vms.filter(keep).sort(byName).map(v => [v.name, path, vc.name, VC_POWER[v.power] || v.power, v.cpu, v.memMB == null ? '' : +(v.memMB / 1024).toFixed(1)]),
    ...node.folders.slice().sort(byName).flatMap(f => vmLines(vc, f, `${path} / ${f.name}`, keep)),
  ];
  const pathOf = (vc, target) => {
    const find = (n, path) => (n === target ? path : n.folders.reduce((got, f) => got || find(f, `${path} / ${f.name}`), ''));
    return (data.get(vc.id)?.tree || []).reduce((got, dc) => got || find(dc, dc.name), '') || target.name;
  };
  const exportVms = (file, lines) => vcCsv(file.replace(/[^\w.-]+/g, '_'), ['VM', 'Folder', 'vCenter', 'Power', 'vCPUs', 'Memory GB'], lines);
  q('.vcExport').onclick = async () => {
    await Promise.all(list.filter(vc => !data.get(vc.id)?.tree).map(fetchTree)); // folded ones were never read
    const failed = list.filter(vc => !data.get(vc.id)?.tree);
    if (failed.length) toast(`Not exported, could not be read: ${failed.map(vc => vc.name).join(', ')}`);
    exportVms('vms', list.flatMap(vc => (data.get(vc.id)?.tree || []).slice().sort(byName).flatMap(dc => vmLines(vc, dc, dc.name))));
  };

  // ---------- recent tasks ----------
  let tasksMode = stored('vcTasks', 'off') === 'off' ? 'off' : 'dock'; // or 'window', which does not outlive the app
  const taskBox = q('#vcTasks');
  const headButton = (textContent, title, fn, className) => el('button', { type: 'button', className: `sm ${className}`, textContent, title, onclick: fn });
  const tasks = vcTaskView(taskBox, () => list.map(vc => vc.id), [
    headButton('Undock', 'Open in its own window', () => setTasks('window'), 'vctUndock'),
    headButton('×', 'Close Recent Tasks', () => setTasks('off'), 'vctClose'),
  ]);
  // Docked and on screen: it polls; otherwise it does not.
  function syncTasks() {
    const show = tasksMode === 'dock' && !root.hidden && list.length > 0;
    taskBox.hidden = !show;
    q('.vcTasksBtn').classList.toggle('on', tasksMode !== 'off');
    q('.vcTasksBtn').setAttribute('aria-pressed', tasksMode !== 'off');
    if (show) tasks.start(); else if (tasksMode !== 'window') tasks.stop();
  }
  function setTasks(mode) {
    if (mode !== 'window' && tasksMode === 'window') api.vcenter.tasksClose();
    if (mode === 'window') { tasks.stop(); api.vcenter.tasksUndock(list.map(vc => vc.id), document.documentElement.dataset.theme || ''); }
    tasksMode = mode;
    store('vcTasks', mode);
    syncTasks();
  }
  q('.vcTasksBtn').onclick = () => setTasks(tasksMode === 'off' ? 'dock' : 'off');
  api.vcenter.onTasksClosed(() => setTasks('dock'));
  new IntersectionObserver(syncTasks).observe(q('.vcCount')); // the page was left or came back

  // ---------- cloning ----------
  const running = new Map(); // clone name -> (percent) => void
  api.vcenter.onCloneProgress((name, pct) => running.get(name)?.(pct));
  async function cloneVm(vc, v, opts, onPct = () => {}) {
    running.set(opts.name, onPct);
    try { await api.vcenter.clone(vc.id, { source: v.id, sourceName: v.name, ...opts }); } finally { running.delete(opts.name); }
  }

  const clonePrefix = v => `${v.name.slice(0, 70)}_clone_`;
  // Same place, compute and storage as the original, powered on, next free <name>_clone_N.
  async function cloneOne(vc, v) {
    try {
      const [name] = await api.vcenter.cloneNames(vc.id, clonePrefix(v), 1, 1);
      if (!await ask({
        title: `Clone ${v.name}?`,
        body: [`Creates ${name} with the same folder, compute and storage, and powers it on.`,
          'It is an identical copy: same hostname, IP settings and Windows SID. With a fixed IP it will clash with the original; use “Multi clone VM” for a unique identity.'],
        ok: 'Clone',
      })) return;
      toast(`Cloning ${v.name} to ${name}…`);
      try {
        await cloneVm(vc, v, { name, powerOn: true, customize: 'none' });
        toast(`${name} created`);
      } finally { reload(vc); }
    } catch (e) { toast(cleanErr(e)); }
  }

  const cloneDlg = $('#vcCloneDlg'), cf = $('#vcCloneForm'), cq = s => cf.querySelector(s);
  let cloning = false, report = [], job = null; // job: { title, show } of the batch, for the side panel
  const jobs = $('#vcJobs');
  const openCloneDlg = () => { if (job) job.show = false; cloneDlg.showModal(); paintJob(); };
  const saveReport = () => {
    const cols = ['vm', 'source', 'status', 'message', 'started', 'duration_s'];
    vcCsv('clone_report', cols, report.map(r => cols.map(c => r[c])));
  };
  // The batch beside the page, once its window is closed. Closing the panel does not stop anything.
  function paintJob() {
    const done = report.filter(r => r.status !== 'WAITING').length, btn = q('.vcJobBtn');
    jobs.hidden = !job?.show || root.hidden;
    btn.hidden = !job || !cloning || job.show;
    btn.textContent = `Cloning ${done}/${report.length}`;
    if (jobs.hidden) return;
    jobs.replaceChildren(
      el('div', { className: 'sphead' }, el('b', { textContent: job.title, title: job.title }), el('span', { className: 'grow' }),
        iconBtn('×', cloning ? 'Close the panel (cloning goes on)' : 'Close', () => { job.show = false; paintJob(); })),
      el('p', { className: 'muted', textContent: `${done} of ${report.length} finished` }),
      el('table', { className: 'kv' }, ...report.map(r => el('tr', {}, el('td', { textContent: r.vm }), el('td', { textContent: r.text })))),
      el('div', { className: 'spacts' },
        el('button', { type: 'button', className: 'sm', textContent: 'Open window', onclick: openCloneDlg }),
        cloning ? null : el('button', { type: 'button', className: 'sm', textContent: 'Save report (CSV)', onclick: saveReport })));
  }
  cloneDlg.addEventListener('close', () => { if (cloning && job) { job.show = true; paintJob(); } });
  q('.vcJobBtn').onclick = () => { job.show = true; paintJob(); };
  const syncCustom = () => {
    for (const l of cf.querySelectorAll('.vc-auto')) l.hidden = cf.elements.customize.value !== 'auto';
    cq('.vc-spec').hidden = cf.elements.customize.value !== 'spec';
  };
  // The folders of the VM's datacenter, as "A / B" paths.
  function folderOptions(vc, v) {
    const has = n => n.vms.some(x => x.id === v.id) || n.folders.some(has);
    const dc = data.get(vc.id)?.tree?.find(has);
    const list_ = (n, path) => n.folders.slice().sort(byName).flatMap(f => [[f.id, path + f.name], ...list_(f, `${path}${f.name} / `)]);
    return dc ? [[dc.folder, `${dc.name} (top level)`], ...list_(dc, '')] : [];
  }

  async function multiClone(vc, v) {
    if (cloning) return openCloneDlg(); // one batch at a time: show its progress
    job = null;
    paintJob();
    cf.reset();
    syncCustom();
    cq('h3').textContent = `Multi clone ${v.name}`;
    cq('.vcErr').textContent = '';
    cq('.vc-progress').hidden = cq('.vcCsv').hidden = true;
    cq('.vcGo').hidden = false;
    cf.elements.prefix.value = clonePrefix(v);
    cf.elements.folder.replaceChildren(el('option', { value: '', textContent: 'Same folder as the source' }),
      ...folderOptions(vc, v).map(([value, textContent]) => el('option', { value, textContent })));
    cf.elements.spec.replaceChildren();
    cf.onsubmit = e => { e.preventDefault(); runBatch(vc, v); };
    cloneDlg.showModal();
    try {
      cf.elements.spec.replaceChildren(...(await api.vcenter.specs(vc.id)).map(n => el('option', { value: n, textContent: n })));
    } catch (e) { cq('.vcErr').textContent = `Customization specs: ${cleanErr(e)}`; }
  }

  async function runBatch(vc, v) {
    const f = cf.elements, err = cq('.vcErr'), go = cq('.vcGo');
    const count = Number(f.count.value) || 0, start = Number(f.start.value) || 0, prefix = f.prefix.value.trim();
    let names = f.names.value.split('\n').map(s => s.trim()).filter(Boolean);
    const opts = { folder: f.folder.value, powerOn: f.powerOn.checked, customize: f.customize.value, spec: f.spec.value, adminPassword: f.adminPassword.value, timeZone: f.timeZone.value };
    if (opts.customize === 'spec' && !opts.spec) { err.textContent = 'This vCenter has no customization spec to pick.'; return; }
    go.hidden = true;
    cloning = true;
    err.textContent = '';
    try {
      if (!names.length && count) names = await api.vcenter.cloneNames(vc.id, prefix || clonePrefix(v), count, start);
    } catch (e) { err.textContent = cleanErr(e); go.hidden = cloning = false; return; }
    names = [...new Set(names)];
    if (!names.length) { err.textContent = 'Give names, or a count.'; go.hidden = cloning = false; return; }

    const hosts = new Map(); // hostname -> the clone that has it (Windows cuts names to 15 characters)
    report = names.map(name => ({ vm: name, source: v.name, status: 'WAITING', message: '', started: '', duration_s: '', text: 'Waiting' }));
    const cells = report.map(() => el('td', { textContent: 'Waiting' }));
    cq('.vc-progress tbody').replaceChildren(...report.map((r, i) => el('tr', {}, el('td', { textContent: r.vm }), cells[i])));
    cq('.vc-progress').hidden = false;
    job = { title: `Multi clone ${v.name}`, show: !cloneDlg.open };
    const say = (i, text) => { cells[i].textContent = report[i].text = text; paintJob(); };
    paintJob();
    const windows = opts.customize === 'auto' && (await api.vcenter.vmInfo(vc.id, v.id).catch(() => null))?.windows;
    const one = async i => {
      const r = report[i], t0 = Date.now();
      r.started = new Date(t0).toISOString();
      try {
        if (opts.customize === 'auto') {
          const host = (await api.vcenter.hostname(r.vm, windows)).toLowerCase();
          if (hosts.has(host)) throw new Error(`hostname ${host} clashes with ${hosts.get(host)}`);
          hosts.set(host, r.vm);
        }
        say(i, 'Cloning…');
        await cloneVm(vc, v, { name: r.vm, ...opts }, pct => say(i, `Cloning… ${pct}%`));
        r.status = 'SUCCESS';
        say(i, '✅ Created');
      } catch (e) {
        r.status = 'FAILED';
        r.message = cleanErr(e);
        say(i, `❌ ${r.message}`);
      }
      r.duration_s = Math.round((Date.now() - t0) / 1000);
      paintJob();
    };
    let next = 0;
    const worker = async () => { while (next < report.length) await one(next++); };
    await Promise.all(Array.from({ length: Math.min(Math.max(Number(f.parallel.value) || 1, 1), 5) }, worker));
    cloning = false;
    cq('.vcCsv').hidden = false;
    paintJob();
    toast(`Multi clone: ${report.filter(r => r.status === 'SUCCESS').length}/${report.length} created`);
    reload(vc);
  }
  cf.elements.customize.onchange = syncCustom;
  cq('.vcCancel').onclick = () => cloneDlg.close(); // a running batch goes on
  cq('.vcCsv').onclick = saveReport;

  // connect: use the saved server with this VM's address if there is one; else open "New connection" filled in.
  async function asServer(vc, v, connect) {
    try {
      const info = await api.vcenter.vmInfo(vc.id, v.id);
      const hosts = [info.ip, info.hostName, v.name].filter(Boolean).map(h => h.toLowerCase());
      const known = servers.find(s => hosts.includes(s.host.toLowerCase()));
      if (known && connect) return connectServer(known);
      if (known) return editServer(known);
      if (!info.ip && !info.hostName) toast('VMware Tools gave no address. Enter the host yourself.');
      editServer({ name: v.name, host: info.ip || info.hostName, type: info.windows ? 'rdp' : 'ssh', env: envOfServer(vc) }, connect);
    } catch (e) { toast(cleanErr(e)); }
  }

  let panelRun = 0;
  async function paintPanel() {
    panel.hidden = !sel || root.hidden || !list.some(x => x.id === sel.vcId);
    const run_ = ++panelRun;
    if (panel.hidden) return;
    const { vcId, vm } = sel, vc = list.find(x => x.id === vcId);
    const rows = extra => [['Power', VC_POWER[vm.power] || vm.power], ['Size', vcSize(vm)], ['vCenter', vc.name], ...extra]
      .map(([k, v]) => el('tr', {}, el('td', { className: 'muted', textContent: k }), el('td', { textContent: v || '—' })));
    const table = el('table', { className: 'kv' }, ...rows([['Guest OS', '…']]));
    panel.replaceChildren(
      el('div', { className: 'sphead' }, el('b', { textContent: vm.name, title: vm.name }), el('span', { className: 'grow' }),
        iconBtn('×', 'Close details', () => { sel = null; paint(); })),
      table,
      el('div', { className: 'spacts' },
        el('button', { type: 'button', className: 'sm primary', textContent: '▶ Connect', disabled: vm.power !== 'POWERED_ON', onclick: () => asServer(vc, vm, true) }),
        el('button', { type: 'button', className: 'sm', textContent: 'Actions…', onclick: () => vmMenu(vc, vm) })));
    let more;
    try {
      const i = await (sel.info ||= api.vcenter.vmInfo(vcId, vm.id)); // one sign-in per selection, not per repaint
      more = [['Guest OS', i.os], ['Host name', i.hostName], ['IP address', i.ip]];
    } catch (e) { more = [['Guest OS', cleanErr(e)]]; }
    if (run_ === panelRun) table.replaceChildren(...rows(more));
  }

  const syncOwn = () => { for (const l of form.querySelectorAll('.vc-own')) l.hidden = !!form.elements.userId.value; };
  form.elements.userId.onchange = syncOwn;

  function edit(v) {
    form.reset();
    form.dataset.id = v?.id || '';
    form.querySelector('h3').textContent = v ? 'Edit vCenter' : 'Add vCenter';
    form.querySelector('.vcErr').textContent = '';
    form.querySelector('.vcSave').disabled = false;
    const f = form.elements;
    f.env.replaceChildren(...envs.list.filter(e => e.id !== 'team').map(e => el('option', { value: e.id, textContent: `${envIcon(e)} ${e.name}` })));
    f.env.value = v ? envOfServer(v) : curEnv === 'all' || curEnv === 'team' ? 'local' : curEnv;
    f.userId.replaceChildren(el('option', { value: '', textContent: 'No user selected' }),
      ...users.map(u => el('option', { value: u.id, textContent: `${u.label} (${u.username})` })));
    f.userId.value = v?.userId || '';
    f.address.value = v ? `${v.host.includes(':') ? `[${v.host}]` : v.host}${v.port === 443 ? '' : `:${v.port}`}` : '';
    f.name.value = v?.name || '';
    f.username.value = v?.userId ? '' : v?.username || '';
    f.password.placeholder = v?.hasPassword ? 'blank = keep' : '';
    syncOwn();
    dlg.showModal();
  }

  form.onsubmit = async e => {
    e.preventDefault();
    const err = form.querySelector('.vcErr'), btn = form.querySelector('.vcSave'), id = form.dataset.id;
    const rec = { id, ...Object.fromEntries(new FormData(form)) };
    err.textContent = 'Checking the certificate…';
    btn.disabled = true;
    try {
      const p = await api.vcenter.probe(rec.address, id);
      if (!dlg.open) return; // cancelled while connecting
      if (!p.trusted && !await ask({
        title: p.changed ? 'The certificate changed' : 'Trust this certificate?',
        body: [p.changed ? `${p.host} presents a different certificate than the one you approved. Continue only if you know why.`
          : `Compare this SHA-256 fingerprint with the certificate of ${p.host}. Your password is only ever sent to this certificate.`,
        el('p', { className: 'mono', textContent: p.fingerprint })],
        ok: 'Trust certificate', danger: p.changed,
      })) { err.textContent = ''; return; }
      const saved = await api.vcenter.save({ ...rec, fingerprint: p.fingerprint });
      dlg.close();
      toast(`${saved.name} saved`);
      data.delete(saved.id); // a new password does not show in the record
      await load();
    } catch (ex) { err.textContent = cleanErr(ex); } finally { btn.disabled = false; }
  };
  form.querySelector('.vcCancel').onclick = () => dlg.close();

  async function remove(vc) {
    if (!await ask({ title: `Remove ${vc.name}?`, body: 'Its address and saved password are removed from EranTerm. Nothing changes in vCenter.', ok: 'Remove', danger: true })) return;
    await api.vcenter.delete(vc.id);
    load();
  }

  const nodeKeys = () => list.flatMap(vc => {
    const keys = n => [`${vc.id}/${n.id}`, ...n.folders.flatMap(keys)];
    return (data.get(vc.id)?.tree || []).flatMap(keys);
  });
  q('.vcAdd').onclick = () => edit();
  q('.vcReload').onclick = () => { for (const vc of list) fetchTree(vc); paint(); };
  q('.vcCollapse').onclick = () => { for (const k of [...list.map(v => v.id), ...nodeKeys()]) folded.add(k); store('vcFolded', [...folded]); paint(); };
  q('.vcExpand').onclick = () => { folded.clear(); store('vcFolded', []); paint(); };
  for (const b of root.querySelectorAll('.vcView')) b.onclick = () => { view = b.dataset.v; store('vcView', view); paint(); };
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && picked.size && !root.hidden && !document.querySelector('dialog[open]')) { picked.clear(); paint(); }
  });
  q('.vcFilter').oninput = paint;
  q('.vcPower').onchange = paint;

  return { load };
}
