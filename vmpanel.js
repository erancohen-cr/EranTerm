/* global api, askName, menuOrder, el, $, ask, toast, cleanErr, envs, users, servers, curEnv, inEnv, envOfServer, envIcon, iconBtn, tiSvg, tiBtn, chev, editServer, connectServer, vcCsv, vcTaskView, multiSelect */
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
  let anchor = null, editing = false; // editing: a VM name is being typed in its row
  const favs = new Set(stored('vcFavs', [])); // 'vCenter id/VM or folder id'; a favorite folder covers everything inside
  let onlyFav = false;
  const favFolded = new Set(); // folding while filtered: starts all open, and leaves the normal tree as it was
  const shutSet = () => (onlyFav ? favFolded : folded);
  const saveFolded = () => { if (!onlyFav) store('vcFolded', [...folded]); };
  const toggleFav = key => { if (!favs.delete(key)) favs.add(key); store('vcFavs', [...favs]); paint(); };
  const favBtn = key => tiBtn('star', favs.has(key) ? 'Unfavorite' : 'Favorite', () => toggleFav(key), 'icon' + (favs.has(key) ? ' star on' : ''));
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

  const toggle = key => { const s = shutSet(); if (!s.delete(key)) s.add(key); saveFolded(); paint(); };
  const counts = vms => {
    const on = vms.filter(v => v.power === 'POWERED_ON').length;
    return el('span', { className: 'updown' }, el('span', { className: 'on', textContent: `● ${on}` }), el('span', { className: 'off', textContent: `● ${vms.length - on}` }));
  };
  const amount = n => `${n} VM${n === 1 ? '' : 's'}`;

  function paint() {
    if (root.hidden || editing) return;
    const text = q('.vcFilter').value.trim().toLowerCase(), power = q('.vcPower').value, filtering = !!(text || power || onlyFav);
    const match = (v, inside) => (inside || v.name.toLowerCase().includes(text)) && (!power || v.power === power);
    const rows = [], shownVms = [];
    const walk = (vc, node, depth, inside, out, inFav) => { // inside: a parent folder matched the search; inFav: it is a favorite
      const hit = inside || (!!text && node.name.toLowerCase().includes(text));
      const key = `${vc.id}/${node.id}`, fav = inFav || favs.has(key);
      const below = [];
      for (const f of node.folders.slice().sort(byName)) walk(vc, f, depth + 1, hit, below, fav);
      const own = node.vms.filter(v => match(v, hit) && (!onlyFav || fav || favs.has(keyOf(vc, v)))).sort(byName);
      if (filtering && !own.length && !below.length && !(onlyFav && fav && !text && !power)) return; // an empty favorite folder still shows
      const shut = !text && shutSet().has(key), all = vcAll(node);
      const tr = el('tr', { className: 'grprow' + (shut ? ' shut' : '') + (depth ? ' sub' : ''), onclick: () => toggle(key) },
        el('td', { colSpan: view === 'tree' ? 6 : 5 }, chev(shut), el('span', { className: 'fico' }, tiSvg(depth ? 'folder' : 'columns')),
          el('b', { textContent: node.name, title: depth ? 'Folder' : 'Datacenter' }),
          el('small', { className: 'muted gn', textContent: amount(all.length) }), counts(all),
          el('span', { className: 'gacts' }, favBtn(key))));
      tr.style.setProperty('--d', depth);
      if (depth) tr.oncontextmenu = e => { e.preventDefault(); folderMenu(vc, node); };
      out.push(tr);
      shownVms.push(...own);
      if (!shut) out.push(...below, ...own.map(v => vmRow(vc, v, depth)));
    };
    for (const vc of list) {
      const d = data.get(vc.id), shut = !text && shutSet().has(vc.id);
      if (!shut && !d) { fetchTree(vc); return paint(); }
      const body = [];
      if (d?.tree) for (const dc of d.tree.slice().sort(byName)) walk(vc, dc, 0, !!text && vc.name.toLowerCase().includes(text), body);
      const all = d?.tree ? d.tree.flatMap(vcAll) : null;
      const tr = el('tr', { className: 'envtr' + (shut ? ' shut' : ''), onclick: () => toggle(vc.id), oncontextmenu: e => { e.preventDefault(); vcMenu(vc); } },
        el('td', { colSpan: view === 'tree' ? 6 : 5 }, chev(shut), el('span', { className: 'ebar' }), el('b', { textContent: vc.name, title: vc.host }),
          el('small', { className: d?.error ? 'vcErr' : 'muted', textContent: d?.error || (d?.loading ? `loading from ${vc.host}…` : all ? amount(all.length) : '') }),
          all ? counts(all) : null,
          el('span', { className: 'gacts' },
            tiBtn('refresh', `Refresh ${vc.name}`, () => reload(vc)),
            tiBtn('edit', 'Edit vCenter', () => edit(vc)),
            tiBtn('trash', 'Remove vCenter', () => remove(vc), 'icon danger'))));
      tr.style.setProperty('--ec', 'var(--accent)');
      if (d?.loading) tr.querySelector('small').before(el('span', { className: 'vcSpin', role: 'status', ariaLabel: 'Loading' }));
      rows.push(tr);
      // first load: placeholder rows where the tree will be; a refresh keeps the old tree and only spins
      if (!shut && d?.loading && !d.tree) rows.push(...[34, 22, 28, 18].map((width, i) => {
        const bar = el('span', { className: 'vcSkel' });
        bar.style.cssText = `width: ${width}%; margin-left: ${i ? 48 : 24}px; animation-delay: ${i * 120}ms`;
        return el('tr', { className: 'vcSkelRow', ariaHidden: 'true' }, el('td', { colSpan: view === 'tree' ? 6 : 5 }, bar));
      }));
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
        el('span', { className: 'sico' }, tiSvg('device-desktop')),
        el('b', { textContent: v.name, title: 'Double-click to rename',
          onclick: e => { if (e.detail === 2 && !(e.metaKey || e.ctrlKey || e.shiftKey)) { e.stopPropagation(); editName(vc, v, e.currentTarget); } } }),
        el('small', { className: 'ip mono', textContent: vcSize(v) })),
      el('td', { textContent: VC_POWER[v.power] || v.power }),
      el('td', { textContent: v.cpu ?? '' }),
      el('td', { textContent: v.memMB == null ? '' : `${+(v.memMB / 1024).toFixed(1)} GB` }),
      el('td', { className: 'r actions' },
        ...(on ? [tiBtn('refresh', VC_ACTIONS.reboot[0], () => run(vc, v, 'reboot')), iconBtn('⏻', VC_ACTIONS.shutdown[0], () => run(vc, v, 'shutdown'))] : []),
        favBtn(keyOf(vc, v)),
        tiBtn('plus', 'Add as server', () => asServer(vc, v, false)),
        on ? iconBtn('▶ Connect', 'Connect to the server with this address, or add it', () => asServer(vc, v, true), 'primary conn')
          : iconBtn('⏻ Power on', VC_ACTIONS.start[0], () => run(vc, v, 'start'), 'conn')));
    tr.style.setProperty('--d', depth);
    tr.dataset.vm = keyOf(vc, v);
    tr.onmousedown = e => { if (e.shiftKey) e.preventDefault(); }; // no text highlight on a range
    tr.onclick = e => {
      if (e.target.closest('button')) return;
      const key = keyOf(vc, v);
      // counted here, not with dblclick: the first click redraws the row, so that event never comes
      if (e.detail === 2 && !(e.metaKey || e.ctrlKey || e.shiftKey)) { if (on) asServer(vc, v, true); return; }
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
    const pick = await api.menu(menuOrder([
      { id: 'connect', label: 'Connect', enabled: on },
      { sep: true },
      { id: 'add', label: 'Add as server…' },
      { id: 'fav', label: favs.has(keyOf(vc, v)) ? 'Unfavorite' : 'Favorite' },
      { sep: true },
      ...Object.entries(VC_ACTIONS).map(([id, [label]]) => ({ id, label, enabled: can[id] })),
      { sep: true },
      { id: 'renameVm', label: 'Rename VM…' },
      { id: 'move', label: 'Move to Folder…' },
      { id: 'host', label: 'Rename Guest OS…', enabled: on },
      { id: 'custom', label: 'Customize Guest OS…', enabled: off },
      { sep: true },
      { id: 'snap', label: 'Take snapshot…' },
      { id: 'snaps', label: 'Snapshot list…' },
      { sep: true },
      { id: 'clone', label: `Clone VM ${v.name}` },
      { id: 'multi', label: 'Multi clone VM…' },
    ]));
    if (pick === 'connect' || pick === 'add') asServer(vc, v, pick === 'connect');
    else if (pick === 'fav') toggleFav(keyOf(vc, v));
    else if (pick === 'snap') takeSnapshot(vc, [v], v.name);
    else if (pick === 'snaps') snapshotList(vc, v);
    else if (pick === 'renameVm') renameVm(vc, v);
    else if (pick === 'move') moveToFolder(vc, [v], v.name);
    else if (pick === 'host') renameHosts(vc, [v]);
    else if (pick === 'custom') customizeGuests(vc, [v]);
    else if (pick === 'clone') cloneOne(vc, v);
    else if (pick === 'multi') multiClone(vc, v);
    else if (pick) run(vc, v, pick);
  }
  const vcMenu = async vc => ({ reload: () => reload(vc), edit: () => edit(vc), del: () => remove(vc) })[await api.menu(menuOrder([
    { id: 'reload', label: 'Refresh' }, { id: 'edit', label: 'Edit vCenter…' }, { id: 'del', label: 'Remove vCenter…' },
  ]))]?.();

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
  const isOff = v => v.power === 'POWERED_OFF';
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
    where: `in ${node.name}`, what: `folder ${node.name}`, folder: node.name, favKey: `${vc.id}/${node.id}`,
    move: () => moveToFolder(vc, [{ id: node.id, name: node.name, folder: true }], `folder ${node.name}`),
    csv: () => exportVms(`vms_${node.name}`, vmLines(vc, node, pathOf(vc, node))),
  });
  // The same menu for the picked VMs.
  function selectionMenu(vc) {
    const chosen = v => picked.has(keyOf(vc, v)), dcs = data.get(vc.id)?.tree || [], vms = dcs.flatMap(vcAll).filter(chosen);
    return manyMenu(vc, vms, {
      where: 'selected', what: amount(vms.length), folder: 'the selection',
      move: () => moveToFolder(vc, vms, amount(vms.length)),
      csv: () => exportVms('vms_selected', dcs.flatMap(dc => vmLines(vc, dc, dc.name, chosen))),
    });
  }
  async function manyMenu(vc, vms, { where, what, folder, csv, move, favKey }) {
    const pickable = id => { const n = vms.filter(APPLIES[id]).length; return { id, label: `${VC_ACTIONS[id][0]} (${n})`, enabled: n > 0 }; };
    const pick = await api.menu(menuOrder([
      ...['start', 'stop', 'suspend', 'reset'].map(pickable),
      { sep: true },
      ...['shutdown', 'reboot'].map(pickable),
      { sep: true },
      { id: 'snap', label: 'Take snapshot…', enabled: vms.length > 0 },
      { id: 'revertLast', label: 'Revert to Latest Snapshot', enabled: vms.length > 0 },
      { id: 'deleteAll', label: 'Delete All Snapshots', enabled: vms.length > 0 },
      { sep: true },
      { id: 'host', label: 'Rename Guest OS…', enabled: vms.some(APPLIES.reboot) },
      { id: 'custom', label: `Customize Guest OS… (${vms.filter(isOff).length})`, enabled: vms.some(isOff) },
      { sep: true },
      { id: 'move', label: 'Move to Folder…', enabled: !!favKey || vms.length > 0 },
      { id: 'csv', label: 'Export to CSV' },
      ...(favKey ? [{ id: 'fav', label: favs.has(favKey) ? 'Unfavorite folder' : 'Favorite folder' }] : []),
    ]));
    if (!pick) return;
    if (pick === 'fav') return toggleFav(favKey);
    if (pick === 'snap') return takeSnapshot(vc, vms, what);
    if (pick === 'host') return renameHosts(vc, vms.filter(APPLIES.reboot), folder);
    if (pick === 'custom') return customizeGuests(vc, vms.filter(isOff));
    if (pick === 'csv') return csv();
    if (pick === 'move') return move();
    const snapshots = { // every VM of the folder, powered on or not
      revertLast: ['Revert to Latest Snapshot', 'Everything changed since each VM\'s current snapshot is lost.'],
      deleteAll: ['Delete All Snapshots', 'All changes are merged into the disks. You can no longer revert.'],
    }[pick];
    const targets = snapshots ? vms : vms.filter(APPLIES[pick]);
    const [label, warning] = snapshots || VC_ACTIONS[pick];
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

  // The VM's name in vCenter (not the guest's hostname).
  async function renameVm(vc, v) {
    applyName(vc, v, await askName(`Rename VM ${v.name}`, v.name));
  }
  function applyName(vc, v, newName) {
    if (!newName || newName === v.name) return;
    if (newName.length > 80 || /[%/\\]/.test(newName)) return toast('A VM name has up to 80 characters, without % / \\');
    sel = null; // the side panel holds the old name
    bulk(vc, [{ ...v, newName }], { action: 'renameVm' }, 'Rename VM');
  }
  // Double-click on the name, like a file in Explorer: Enter or clicking away saves, Esc cancels.
  function editName(vc, v, label) {
    const input = el('input', { className: 'vcRename', value: v.name, maxLength: 80, spellcheck: false, ariaLabel: `New name of ${v.name}` });
    const end = save => {
      if (!editing) return;
      editing = false;
      paint();
      if (save) applyName(vc, v, input.value.trim());
    };
    for (const type of ['click', 'mousedown', 'contextmenu']) input.addEventListener(type, e => e.stopPropagation()); // the row's own actions
    input.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false);
    };
    input.onblur = () => end(true);
    editing = true; // no repaint until done: it would drop what is being typed
    label.replaceWith(input);
    input.focus();
    input.select();
  }

  // ---------- guest hostname ----------
  const asHostname = name => name.replace(/[^a-zA-Z0-9-]+/g, '-').slice(0, 63).replace(/^-+|-+$/g, '');
  // One VM: a single field. A folder: how to name them all. folder: its name, when this is a folder action.
  function renameHosts(vc, vms, folder) {
    const dlg = $('#vcHostDlg'), form = $('#vcHostForm'), f = form.elements, many = folder !== undefined;
    const err = form.querySelector('.vcErr');
    form.reset();
    err.textContent = '';
    form.querySelector('h3').textContent = many ? `Rename Guest OS: ${amount(vms.length)} powered on in ${folder}` : `Rename Guest OS: ${vms[0].name}`;
    form.querySelector('.vch-one').hidden = many;
    form.querySelector('.vch-many').hidden = !many;
    const initial = asHostname(vms[0].name);
    f.hostname.value = initial;
    // a Windows guest takes 15 characters: shorten the default once the OS is known, unless already edited
    if (!many) api.vcenter.vmInfo(vc.id, vms[0].id).then(async i => {
      if (!i.windows) return;
      const short = await api.vcenter.hostname(vms[0].name, true);
      if (f.hostname.value === initial) f.hostname.value = short;
    }).catch(() => {});
    f.userId.replaceChildren(el('option', { value: '', textContent: 'Enter manually' }),
      ...users.filter(u => u.hasPassword).map(u => el('option', { value: u.id, textContent: `${u.label} (${u.username})` })));
    const syncUser = () => {
      for (const l of form.querySelectorAll('.vch-own')) {
        l.hidden = !!f.userId.value;
        l.querySelector('input').disabled = l.hidden; // a hidden required field would block Rename
      }
    };
    f.userId.onchange = syncUser;
    syncUser();
    form.querySelector('.vcCancel').onclick = () => dlg.close();
    form.onsubmit = async e => {
      e.preventDefault();
      const items = vms.map(v => ({ id: v.id, name: v.name, newName: many ? '' : f.hostname.value.trim() }));
      if (!many && !/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(items[0].newName)) { err.textContent = 'Use letters, digits and “-” only.'; return; }
      const login = f.userId.value ? { userId: f.userId.value } : { user: f.user.value, password: f.password.value };
      const opts = { action: 'rename', naming: many ? f.naming.value : '', ...login, restart: f.restart.checked };
      dlg.close();
      f.password.value = '';
      await bulk(vc, items, opts, 'Rename Guest OS');
    };
    dlg.showModal();
  }

  // ---------- customize existing VMs ----------
  async function customizeGuests(vc, vms) {
    const dlg = $('#vcCustDlg'), form = $('#vcCustForm'), f = form.elements;
    const err = form.querySelector('.vcErr'), go = form.querySelector('.vcGo');
    const sync = () => {
      for (const l of form.querySelectorAll('.vc-auto')) l.hidden = f.customize.value !== 'auto';
      if (f.userId.value) form.querySelector('.vc-pw').hidden = true; // the saved user's password is used
      form.querySelector('.vc-spec').hidden = f.customize.value !== 'spec';
      err.textContent = '';
    };
    form.reset();
    form.querySelector('h3').textContent = `Customize Guest OS: ${vms.length === 1 ? vms[0].name : amount(vms.length)}`;
    f.userId.replaceChildren(el('option', { value: '', textContent: 'Enter password manually' }),
      ...users.filter(u => u.hasPassword).map(u => el('option', { value: u.id, textContent: `${u.label} (${u.username})` })));
    f.spec.replaceChildren();
    go.disabled = false;
    sync();
    f.customize.onchange = f.userId.onchange = sync;
    f.adminPassword.oninput = () => { err.textContent = ''; };
    form.querySelector('.vcCancel').onclick = () => dlg.close();
    form.onsubmit = async e => {
      e.preventDefault();
      const opts = { customize: f.customize.value, spec: f.spec.value, userId: f.userId.value, adminPassword: f.userId.value ? '' : f.adminPassword.value, timeZone: f.timeZone.value, powerOn: f.powerOn.checked };
      if (opts.customize === 'spec' && !opts.spec) { err.textContent = 'This vCenter has no customization spec to pick.'; return; }
      go.disabled = true;
      if (opts.customize === 'auto' && !opts.userId && !opts.adminPassword) {
        const infos = await Promise.all(vms.map(v => api.vcenter.vmInfo(vc.id, v.id).catch(() => null)));
        if (infos.some(i => i?.windows)) { err.textContent = 'GuestOS password is needed'; go.disabled = false; return; }
      }
      if (!dlg.open) return; // cancelled meanwhile
      dlg.close();
      f.adminPassword.value = '';
      toast(`Customize Guest OS: started on ${amount(vms.length)}`);
      try {
        const failed = (await api.vcenter.customize(vc.id, vms.map(v => ({ id: v.id, name: v.name })), opts)).filter(r => r.error);
        if (!failed.length) toast('Customize Guest OS: done');
        else await ask({ title: `Customize Guest OS: ${failed.length} of ${vms.length} failed`, body: failed.map(r => `${r.name}: ${r.error}`), ok: 'Close' });
      } catch (e) { toast(cleanErr(e)); } finally { reload(vc); }
    };
    dlg.showModal();
    try {
      f.spec.replaceChildren(...(await api.vcenter.specs(vc.id)).map(n => el('option', { value: n, textContent: n })));
    } catch (e) { err.textContent = `Customization specs: ${cleanErr(e)}`; }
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
    q('.vcTasksArrow').textContent = tasksMode === 'off' ? '▸' : '▾';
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
  const multiPrefix = v => `${v.name.slice(0, 76)}_`;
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
  cloneDlg.addEventListener('close', () => { folderWin?.close(); if (cloning && job) { job.show = true; paintJob(); } });
  q('.vcJobBtn').onclick = () => { job.show = true; paintJob(); };
  // Windows with a unique identity cannot power on without a GuestOS password: the box is greyed out until there is one.
  let srcWindows = false, wantPower = true;
  const syncPower = () => {
    const f = cf.elements, box = f.powerOn;
    const locked = srcWindows && f.customize.value === 'auto' && !f.userId.value && !f.adminPassword.value;
    box.disabled = locked;
    box.checked = !locked && wantPower;
    box.closest('label').classList.toggle('off', locked);
  };
  const syncCustom = () => {
    syncPower();
    for (const l of cf.querySelectorAll('.vc-auto')) l.hidden = cf.elements.customize.value !== 'auto';
    if (cf.elements.userId.value) cq('.vc-pw').hidden = true; // the saved user's password is used
    cq('.vc-spec').hidden = cf.elements.customize.value !== 'spec';
  };
  // [{ node, value }] from the datacenter down to the folder `value`; value: what is put in it (a datacenter's top folder has its own id).
  const pathTo = (node, value, id) => {
    if (id === value) return [{ node, value: id }];
    for (const f of node.folders) {
      const rest = pathTo(f, value, f.id);
      if (rest) return [{ node, value: id }, ...rest];
    }
    return null;
  };
  const folderPath = (dc, value) => (dc && pathTo(dc, value, dc.folder)) || [];

  // The folder tree of one datacenter in its own resizable window. The window is empty: this page draws into it.
  // onChange(value): a folder was clicked. onOk(value): the OK button. skip: folder ids left out, with what is under them.
  // canOk(value): whether the button is enabled.
  let folderWin = null;
  function folderWindow({ vc, dc, value, title, ok = 'OK', skip = new Set(), canOk = () => true, onChange = () => {}, onOk = () => {} }) {
    folderWin?.close();
    const w = folderWin = window.open('', 'vcFolder', 'width=460,height=560,resizable=yes');
    if (!w) return;
    const doc = w.document;
    doc.title = title;
    doc.documentElement.dataset.theme = document.documentElement.dataset.theme || '';
    doc.head.append(el('link', { rel: 'stylesheet', href: new URL('style.css', location.href).href }));
    const shutIds = new Set(); // folded here
    let fav = false, adding = null, chosen = value; // adding: key of the folder a new one is being typed under
    for (const { node } of folderPath(dc, value).slice(0, -1)) shutIds.delete(node.id);
    const search = el('input', { type: 'search', placeholder: 'Search folders…', spellcheck: false, ariaLabel: 'Search folders', oninput: () => paintTree() });
    const power = el('select', { ariaLabel: 'Folders with VMs in this state', onchange: () => paintTree() },
      ...[['', 'Any power state'], ['POWERED_ON', '● Has powered on'], ['POWERED_OFF', '● Has powered off'], ['SUSPENDED', '○ Has suspended']]
        .map(([v, textContent]) => el('option', { value: v, textContent })));
    const favOnly = tiBtn('star', 'Show favorite folders only', () => {
      fav = !fav;
      favOnly.classList.toggle('on', fav);
      favOnly.setAttribute('aria-pressed', fav);
      paintTree();
    }, 'vcPickFav');
    favOnly.setAttribute('aria-pressed', false);
    const tree = el('div', { className: 'vcPickList', role: 'listbox', ariaLabel: 'Folders' });
    const err = el('p', { className: 'vcErr', role: 'alert' });
    const field = el('input', { readOnly: true, ariaLabel: 'Folder' });
    const okBtn = el('button', { type: 'button', className: 'primary', textContent: ok, onclick: () => { w.close(); onOk(chosen); } });
    const sprites = [...document.querySelectorAll('body > svg[width="0"]')].map(x => doc.importNode(x, true));
    doc.body.className = 'vcform vcPickWin vcPick';
    doc.body.append(...sprites, el('div', { className: 'vcPickBar' }, search, power, favOnly), tree, err,
      el('label', { className: 'vcPickField' }, el('span', { textContent: 'Folder' }), field),
      el('menu', {}, el('button', { type: 'button', textContent: 'Cancel', hidden: ok === 'OK', onclick: () => w.close() }), okBtn));
    doc.onkeydown = e => { if (e.key === 'Escape') w.close(); };

    const choose = v => { chosen = v; err.textContent = ''; onChange(v); paintTree(); };
    async function create(node, nodeValue, name) {
      if (!name) return;
      if (name.length > 80 || /[%/\\]/.test(name)) { err.textContent = 'A folder name has up to 80 characters, without % / \\'; return; }
      try {
        const id = await api.vcenter.createFolder(vc.id, nodeValue, name);
        node.folders.push({ id, name, folders: [], vms: [] }); // shown at once; the next refresh reads it from vCenter
        adding = null;
        search.value = '';
        shutIds.delete(node.id);
        paint();
        if (!w.closed) choose(id);
      } catch (e) { err.textContent = cleanErr(e); }
    }
    // A name field under the folder: Enter creates, Esc cancels.
    function newRow(node, nodeValue, depth) {
      const input = el('input', { placeholder: `New folder in ${node.name}`, maxLength: 80, spellcheck: false, ariaLabel: `New folder in ${node.name}` });
      input.onkeydown = e => {
        e.stopPropagation();
        if (e.key === 'Enter') create(node, nodeValue, input.value.trim());
        else if (e.key === 'Escape') { adding = null; paintTree(); }
      };
      const row = el('div', { className: 'vcPickRow vcPickNew' }, el('span', { className: 'vcTwist' }), el('span', { className: 'fico' }, tiSvg('folder')), input);
      row.style.setProperty('--d', depth);
      return row;
    }
    function paintTree() {
      const text = search.value.trim().toLowerCase(), state = power.value;
      const filtering = !!(text || state || fav);
      let input = null;
      // → this folder's rows and the shown ones below it
      const walk = (node, nodeValue, depth, inText, inFav) => {
        if (skip.has(node.id)) return [];
        const key = `${vc.id}/${node.id}`, hitText = inText || node.name.toLowerCase().includes(text), isFav = inFav || favs.has(key);
        const below = node.folders.slice().sort(byName).flatMap(f => walk(f, f.id, depth + 1, !!text && hitText, isFav));
        const vms = vcAll(node), self = hitText && (!state || vms.some(x => x.power === state)) && (!fav || isFav);
        if (!self && !below.length) return [];
        const shut = !filtering && shutIds.has(node.id) && adding !== key;
        const twist = el('span', { className: 'vcTwist' }, ...(node.folders.length ? [chev(shut)] : []));
        twist.onclick = e => { e.stopPropagation(); if (!shutIds.delete(node.id)) shutIds.add(node.id); paintTree(); };
        const add = tiBtn('plus', `New folder in ${node.name}`, () => { adding = key; paintTree(); }, 'icon vcPickAdd');
        const on = nodeValue === chosen;
        const row = el('div', { className: 'vcPickRow' + (on ? ' on' : ''), role: 'option', tabIndex: 0, ariaSelected: String(on) },
          twist, el('span', { className: 'fico' }, tiSvg(depth ? 'folder' : 'columns')), el('span', { className: 'vcPickName', textContent: node.name }),
          add, counts(vms), tiBtn('star', favs.has(key) ? 'Unfavorite' : 'Favorite', () => { toggleFav(key); paintTree(); }, 'icon' + (favs.has(key) ? ' star on' : '')));
        row.style.setProperty('--d', depth);
        // counted on click: choosing redraws the row, so a dblclick event never comes
        row.onclick = e => { if (e.target.closest('button')) return; choose(nodeValue); if (e.detail === 2 && ok === 'OK') w.close(); };
        row.onkeydown = e => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); choose(nodeValue); } };
        const typing = adding === key ? [input = newRow(node, nodeValue, depth + 1)] : [];
        return [row, ...typing, ...(shut ? [] : below)];
      };
      const rows = dc ? walk(dc, dc.folder, 0, false, false) : [];
      tree.replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', textContent: 'No folder matches.' })]));
      const path = folderPath(dc, chosen).map(x => x.node.name);
      field.value = path.at(-1) || '';
      field.title = path.join(' / ');
      okBtn.disabled = !path.length || !canOk(chosen);
      input?.querySelector('input').focus();
    }
    paintTree();
    const on = tree.querySelector('.vcPickRow.on');
    on?.scrollIntoView({ block: 'nearest' });
    on?.focus();
  }

  // Move to Folder: VMs (or one folder) of one datacenter. items: [{ id, name, folder?: true }]
  function moveToFolder(vc, items, what) {
    const ids = new Set(items.map(i => i.id));
    const parents = new Set(); // the folders (as destinations) the items are in now
    const scan = (node, value) => {
      let found = 0;
      for (const x of [...node.vms, ...node.folders]) if (ids.has(x.id)) { parents.add(value); found++; }
      return found + node.folders.reduce((n, f) => n + scan(f, f.id), 0);
    };
    const dc = data.get(vc.id)?.tree?.find(d => { parents.clear(); return scan(d, d.folder) === ids.size; });
    if (!dc) return toast('Move VMs of one datacenter at a time');
    const current = parents.size === 1 ? [...parents][0] : '';
    folderWindow({
      vc, dc, value: current, title: `Move ${what} to folder`, ok: 'Move',
      skip: new Set(items.filter(i => i.folder).map(i => i.id)), // a folder cannot go into itself
      canOk: v => v !== current,
      onOk: async dest => {
        const name = folderPath(dc, dest).at(-1).node.name;
        try {
          await api.vcenter.move(vc.id, dest, items.map(i => ({ id: i.id, name: i.name, folder: !!i.folder })));
          toast(`${what} moved to ${name}`);
          sel = null;
          picked.clear();
        } catch (e) { toast(cleanErr(e)); } finally { reload(vc); }
      },
    });
  }

  // Multi clone → Folder
  let pick; // { vc, dc, home: the source VM's folder }
  function paintFolderBtn() {
    const path = folderPath(pick?.dc, cf.elements.folder.value).map(x => x.node.name), btn = cq('.vcFolderBtn');
    btn.textContent = path.at(-1) || 'Same folder as the source';
    btn.title = path.join(' / ');
  }
  cq('.vcFolderBtn').onclick = () => folderWindow({
    vc: pick.vc, dc: pick.dc, value: cf.elements.folder.value, title: 'Folder for the clones',
    onChange: v => { cf.elements.folder.value = v; paintFolderBtn(); },
  });

  // Whole numbers only: a number field would otherwise take "1.5", "-2" and "1e3".
  for (const name of ['count', 'start', 'parallel']) {
    cf.elements[name].addEventListener('beforeinput', e => { if (e.data && !/^\d+$/.test(e.data)) e.preventDefault(); });
  }

  async function multiClone(vc, v) {
    if (cloning) return openCloneDlg(); // one batch at a time: show its progress
    job = null;
    paintJob();
    cf.reset();
    srcWindows = false;
    wantPower = true;
    cf.elements.userId.replaceChildren(el('option', { value: '', textContent: 'Enter password manually' }),
      ...users.filter(u => u.hasPassword).map(u => el('option', { value: u.id, textContent: `${u.label} (${u.username})` })));
    syncCustom();
    cq('h3').textContent = `Multi clone ${v.name}`;
    cq('.vcErr').textContent = '';
    cq('.vc-progress').hidden = cq('.vcCsv').hidden = true;
    cq('.vcCancel').textContent = 'Close';
    cq('.vcGo').hidden = false;
    cf.elements.prefix.value = multiPrefix(v);
    const has = n => n.vms.some(x => x.id === v.id) || n.folders.some(has);
    pick = { vc, dc: data.get(vc.id)?.tree?.find(has) };
    const holds = n => (n.vms.some(x => x.id === v.id) ? n : n.folders.map(holds).find(Boolean));
    const own = pick.dc && holds(pick.dc);
    pick.home = own ? (own === pick.dc ? pick.dc.folder : own.id) : '';
    cf.elements.folder.value = pick.home;
    folderWin?.close();
    paintFolderBtn();
    cf.elements.spec.replaceChildren();
    cf.onsubmit = e => { e.preventDefault(); runBatch(vc, v); };
    cloneDlg.showModal();
    const dialog = pick;
    api.vcenter.vmInfo(vc.id, v.id).then(i => {
      if (pick !== dialog) return; // opened for another VM meanwhile
      srcWindows = !!i.windows;
      if (!cloning) syncPower();
    }).catch(() => {}); // unknown OS: the check on Clone still applies
    try {
      cf.elements.spec.replaceChildren(...(await api.vcenter.specs(vc.id)).map(n => el('option', { value: n, textContent: n })));
    } catch (e) { cq('.vcErr').textContent = `Customization specs: ${cleanErr(e)}`; }
  }

  async function runBatch(vc, v) {
    const f = cf.elements, err = cq('.vcErr'), go = cq('.vcGo');
    const count = Number(f.count.value) || 0, start = Number(f.start.value) || 0, prefix = f.prefix.value.trim();
    let names = f.names.value.split('\n').map(s => s.trim()).filter(Boolean);
    const opts = { folder: f.folder.value === pick.home ? '' : f.folder.value, powerOn: f.powerOn.checked, customize: f.customize.value, spec: f.spec.value, userId: f.userId.value, adminPassword: f.userId.value ? '' : f.adminPassword.value, timeZone: f.timeZone.value };
    if (opts.customize === 'spec' && !opts.spec) { err.textContent = 'This vCenter has no customization spec to pick.'; return; }
    go.hidden = true;
    cloning = true;
    err.textContent = '';
    try {
      if (!names.length && count) names = await api.vcenter.cloneNames(vc.id, prefix || multiPrefix(v), count, start);
    } catch (e) { err.textContent = cleanErr(e); go.hidden = cloning = false; return; }
    names = [...new Set(names)];
    if (!names.length) { err.textContent = 'Give names, or a count.'; go.hidden = cloning = false; return; }
    // sysprep needs a password: asked for only to power on, else the clones are left as identical copies
    const windows = opts.customize === 'auto' && (await api.vcenter.vmInfo(vc.id, v.id).catch(() => null))?.windows;
    const noPassword = windows && !opts.userId && !opts.adminPassword;
    if (noPassword && opts.powerOn) { err.textContent = 'GuestOS password is required'; go.hidden = cloning = false; return; }
    if (noPassword) opts.customize = 'none'; // never sysprep with a blank Administrator password

    const hosts = new Map(); // hostname -> the clone that has it (Windows cuts names to 15 characters)
    report = names.map(name => ({ vm: name, source: v.name, status: 'WAITING', message: '', started: '', duration_s: '', text: 'Waiting' }));
    const cells = report.map(() => el('td', { textContent: 'Waiting' }));
    cq('.vc-progress tbody').replaceChildren(...report.map((r, i) => el('tr', {}, el('td', { textContent: r.vm }), cells[i])));
    cq('.vc-progress').hidden = false;
    cq('.vcCancel').textContent = 'Hide';
    job = { title: `Multi clone ${v.name}`, show: !cloneDlg.open };
    const say = (i, text) => { cells[i].textContent = report[i].text = text; paintJob(); };
    paintJob();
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
        if (noPassword) r.message = 'Not customized (no GuestOS password)';
        say(i, noPassword ? `✅ Created. ${r.message}` : '✅ Created');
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
  cf.elements.customize.onchange = cf.elements.userId.onchange = () => { syncCustom(); cq('.vcErr').textContent = ''; };
  cf.elements.adminPassword.oninput = () => { syncPower(); cq('.vcErr').textContent = ''; };
  cf.elements.powerOn.onchange = () => { wantPower = cf.elements.powerOn.checked; };
  cf.elements.powerOn.closest('label').onclick = () => { if (cf.elements.powerOn.disabled) cq('.vcErr').textContent = 'GuestOS password is required'; };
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

  const CUSTOMIZED = { done: 'Yes', failed: 'Failed', pending: 'Set, runs at next power on', none: 'No' };
  // What a copy still shares with its source, depending on whether it was customized.
  function sameAsSource({ from, custom }, windows) {
    const source = from.kind === 'template' ? 'template' : 'source VM';
    const identity = [`Computer name (hostname)`, windows ? 'Windows SID' : 'SSH host keys and machine ID', 'IP settings (a fixed IP clashes)', 'Domain or workgroup membership'];
    const contents = ['Installed software, files and settings', windows ? 'Local users and their passwords' : 'Users and their passwords', 'Agent and sensor IDs stored on disk'];
    const list = items => el('ul', {}, ...items.map(t => el('li', { textContent: t })));
    const head = { done: `Still the same as the ${source}:`, pending: `Same as the ${source} until the next power on:` }[custom] || `Not unique, identical to the ${source}:`;
    return el('details', { className: 'vcsame' },
      el('summary', {}, el('span', { className: 'qhelp', textContent: 'i' }), ` What is identical to the ${source}?`),
      el('p', { textContent: head }),
      list(custom === 'done' ? contents : [...identity, ...contents]),
      el('p', { className: 'muted', textContent: custom === 'done'
        ? 'Unique: VM name, MAC address, computer name, and what the customization resets (on Windows: the SID).'
        : 'Unique: VM name, MAC address and the VM’s IDs in vCenter.' }));
  }

  let panelRun = 0;
  async function paintPanel() {
    panel.hidden = !sel || root.hidden || !list.some(x => x.id === sel.vcId);
    const run_ = ++panelRun;
    if (panel.hidden) return;
    const { vcId, vm } = sel, vc = list.find(x => x.id === vcId);
    const rows = extra => [['Size', vcSize(vm)], ['vCenter', vc.name], ...extra]
      .map(([k, v]) => el('tr', {}, el('td', { className: 'muted', textContent: k }), el('td', { textContent: v || '—' })));
    const table = el('table', { className: 'kv' }, ...rows([['Guest OS', '…'], ['Cloned from', '…'], ['Customized', '…']]));
    const same = el('div');
    panel.replaceChildren(
      el('div', { className: 'vchead' },
        el('span', { className: 'vchead-ico' }, tiSvg('device-desktop')),
        el('div', { className: 'vchead-text' },
          el('h2', { textContent: vm.name, title: vm.name }),
          el('span', { className: `vcstate ${vm.power}`, textContent: VC_POWER[vm.power] || vm.power })),
        iconBtn('×', 'Close details', () => { sel = null; paint(); })),
      table, same,
      el('div', { className: 'spacts' },
        el('button', { type: 'button', className: 'sm primary', textContent: '▶ Connect', disabled: vm.power !== 'POWERED_ON', onclick: () => asServer(vc, vm, true) }),
        el('button', { type: 'button', className: 'sm', textContent: 'Actions…', onclick: () => vmMenu(vc, vm) })));
    // one sign-in each per selection, not per repaint
    const failed = e => ({ error: cleanErr(e) });
    const [i, o] = await Promise.all([
      (sel.info ||= api.vcenter.vmInfo(vcId, vm.id)).catch(failed),
      (sel.origin ||= api.vcenter.origin(vcId, vm.id)).catch(failed),
    ]);
    if (run_ !== panelRun) return;
    table.replaceChildren(...rows([
      ...(i.error ? [['Guest OS', i.error]] : [['Guest OS', i.os], ['Host name', i.hostName], ['IP address', i.ip]]),
      ...(o.error ? [['Cloned from', o.error]] : [
        ['Cloned from', o.from ? `${o.from.kind === 'template' ? 'Template' : 'VM'}: ${o.from.name}` : 'Not recorded'],
        ['Customized', o.from || o.custom !== 'none' ? CUSTOMIZED[o.custom] : 'Not recorded'],
      ]),
    ]));
    if (o.from) same.replaceChildren(sameAsSource(o, i.windows));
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
  q('.vcCollapse').onclick = () => { for (const k of [...list.map(v => v.id), ...nodeKeys()]) shutSet().add(k); saveFolded(); paint(); };
  q('.vcExpand').onclick = () => { shutSet().clear(); saveFolded(); paint(); };
  for (const b of root.querySelectorAll('.vcView')) b.onclick = () => { view = b.dataset.v; store('vcView', view); paint(); };
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && picked.size && !root.hidden && !document.querySelector('dialog[open]')) { picked.clear(); paint(); }
  });
  q('.vcFav').onclick = e => {
    onlyFav = !onlyFav;
    favFolded.clear();
    e.currentTarget.classList.toggle('on', onlyFav);
    e.currentTarget.setAttribute('aria-pressed', onlyFav);
    paint();
  };
  q('.vcFilter').oninput = paint;
  q('.vcPower').onchange = paint;

  return { load };
}
