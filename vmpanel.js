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
  async function manyMenu(vc, vms, { where, what, folder, csv, favKey }) {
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
      { id: 'csv', label: 'Export to CSV' },
      ...(favKey ? [{ id: 'fav', label: favs.has(favKey) ? 'Unfavorite folder' : 'Favorite folder' }] : []),
    ]));
    if (!pick) return;
    if (pick === 'fav') return toggleFav(favKey);
    if (pick === 'snap') return takeSnapshot(vc, vms, what);
    if (pick === 'host') return renameHosts(vc, vms.filter(APPLIES.reboot), folder);
    if (pick === 'custom') return customizeGuests(vc, vms.filter(isOff));
    if (pick === 'csv') return csv();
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
  cloneDlg.addEventListener('close', () => { if (cloning && job) { job.show = true; paintJob(); } });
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
  // Multi clone → Another folder: the folders of the source VM's datacenter as a tree, with its own filters.
  const pickShut = new Set();
  let pickFav = false, pick; // pick: { vc, dc, home: the source VM's folder }
  function paintPick() {
    const text = cq('.vcPickQ').value.trim().toLowerCase(), power = cq('.vcPickPower').value, chosen = cf.elements.folder.value;
    const filtering = !!(text || power || pickFav);
    // value: what the clone is put in (a datacenter's top folder has its own id). → this folder's rows and the shown ones below it
    const walk = (node, value, depth, inText, inFav) => {
      const key = `${pick.vc.id}/${node.id}`, hitText = inText || node.name.toLowerCase().includes(text), fav = inFav || favs.has(key);
      const below = node.folders.slice().sort(byName).flatMap(f => walk(f, f.id, depth + 1, !!text && hitText, fav));
      const vms = vcAll(node), self = hitText && (!power || vms.some(x => x.power === power)) && (!pickFav || fav);
      if (!self && !below.length) return [];
      const shut = !filtering && pickShut.has(key);
      const twist = el('span', { className: 'vcTwist' }, ...(node.folders.length ? [chev(shut)] : []));
      twist.onclick = e => { e.stopPropagation(); if (!pickShut.delete(key)) pickShut.add(key); paintPick(); };
      const add = tiBtn('plus', `New folder in ${node.name}`, () => newFolder(node, value), 'icon vcPickAdd');
      add.type = 'button';
      const row = el('div', { className: 'vcPickRow' + (value === chosen ? ' on' : ''), role: 'option', tabIndex: 0, ariaSelected: String(value === chosen) },
        twist, el('span', { className: 'fico' }, tiSvg(depth ? 'folder' : 'columns')), el('span', { className: 'vcPickName', textContent: node.name }),
        add, counts(vms), tiBtn('star', favs.has(key) ? 'Unfavorite' : 'Favorite', () => { toggleFav(key); paintPick(); }, 'icon' + (favs.has(key) ? ' star on' : '')));
      row.lastChild.type = 'button'; // inside the form: it must not start the clone
      row.style.setProperty('--d', depth);
      const choose = () => { cf.elements.folder.value = value; paintFolderBtn(); paintPick(); };
      // counted on click: choosing redraws the row, so a dblclick event never comes
      row.onclick = e => { choose(); if (e.detail === 2) showPick(false); };
      row.onkeydown = e => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); choose(); } };
      return [row, ...(shut ? [] : below)];
    };
    const rows = pick?.dc ? walk(pick.dc, pick.dc.folder, 0, false, false) : [];
    cq('.vcPickList').replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', textContent: 'No folder matches.' })]));
  }
  // [{ node, value }] from the datacenter down to the folder `value`; value: what a clone is put in.
  const pathTo = (node, value, id) => {
    if (id === value) return [{ node, value: id }];
    for (const f of node.folders) {
      const rest = pathTo(f, value, f.id);
      if (rest) return [{ node, value: id }, ...rest];
    }
    return null;
  };
  const chosenPath = () => (pick?.dc && pathTo(pick.dc, cf.elements.folder.value, pick.dc.folder)) || [];
  function paintFolderBtn() {
    const path = chosenPath().map(x => x.node.name), btn = cq('.vcFolderBtn');
    btn.textContent = path.at(-1) || 'Same folder as the source';
    btn.title = path.join(' / ');
  }
  function showPick(open) {
    cq('.vcPick').hidden = !open;
    cq('.vcFolderBtn').setAttribute('aria-expanded', open);
    if (!open) return;
    for (const { node } of chosenPath().slice(0, -1)) pickShut.delete(`${pick.vc.id}/${node.id}`); // unfold down to it
    paintPick();
    const on = cq('.vcPickRow.on');
    on?.scrollIntoView({ block: 'nearest' });
    on?.focus();
  }
  cq('.vcFolderBtn').onclick = () => showPick(cq('.vcPick').hidden);
  async function newFolder(parent, parentValue) {
    const name = await askName(`New folder in ${parent.name}`);
    if (!name) return;
    if (name.length > 80 || /[%/\\]/.test(name)) return toast('A folder name has up to 80 characters, without % / \\');
    try {
      const id = await api.vcenter.createFolder(pick.vc.id, parentValue, name);
      parent.folders.push({ id, name, folders: [], vms: [] }); // shown at once; the next refresh reads it from vCenter
      pickShut.delete(`${pick.vc.id}/${parent.id}`);
      cf.elements.folder.value = id;
      cq('.vcPickQ').value = '';
      paintFolderBtn();
      paint();
      showPick(true);
    } catch (e) { toast(cleanErr(e)); }
  }
  cq('.vcPickQ').oninput = cq('.vcPickPower').onchange = paintPick;
  cq('.vcPickQ').onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); }; // would start the clone
  cq('.vcPickFav').onclick = () => {
    pickFav = !pickFav;
    cq('.vcPickFav').classList.toggle('on', pickFav);
    cq('.vcPickFav').setAttribute('aria-pressed', pickFav);
    paintPick();
  };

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
    cq('.vcPickQ').value = cq('.vcPickPower').value = '';
    pickShut.clear();
    pickFav = false;
    cq('.vcPickFav').classList.remove('on');
    cq('.vcPickFav').setAttribute('aria-pressed', false);
    showPick(false);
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
