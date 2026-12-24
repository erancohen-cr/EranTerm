/* global api */
// vCenter Recent Tasks: the same view docked at the bottom of the vCenter page and in its own window (vctasks.html).
// Also the CSV download the vCenter pages share.

// rows: arrays in the order of cols. Text starting like a formula is quoted so Excel does not run it.
function vcCsv(name, cols, rows) {
  const cell = x => `"${String(x ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
  const csv = `\ufeff${[cols, ...rows].map(r => r.map(cell).join(',')).join('\n')}\n`;
  const a = Object.assign(document.createElement('a'), {
    download: `${name}_${new Date().toISOString().slice(0, 10)}.csv`, href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Fills root. ids() → the vCenters to show; buttons: what the host adds to the header (undock / dock / close).
// → { start, stop }: it asks vCenter only between the two.
function vcTaskView(root, ids, buttons) {
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const COLS = ['Task', 'Target', 'Status', 'Initiator', 'Queued', 'Started', 'Completed', 'vCenter'];
  const when = t => (t ? new Date(t).toLocaleString() : '');
  const values = t => [t.task, t.target, t.status, t.user, when(t.queued), when(t.started), when(t.completed), t.vc];
  let list = [], timer = null, run = 0, past = false; // past: showing History, not the live list
  const body = make('tbody'), note = make('small', { className: 'muted' });
  const csv = make('button', { type: 'button', className: 'sm', textContent: 'Export CSV', disabled: true, onclick: () => vcCsv(past ? 'vcenter_history' : 'vcenter_tasks', past ? [...COLS, 'Source'] : COLS, list.map(t => (past ? [...values(t), t.source] : values(t)))) });
  const title = make('b', { textContent: 'Recent Tasks' }), source = make('th', { textContent: 'Source', hidden: true });
  const hist = make('button', { type: 'button', className: 'sm', textContent: 'History', title: 'Saved tasks and actions (Settings → vCenter)', hidden: true, onclick: () => { setPast(!past); refresh(); } });
  function setPast(on) {
    past = on;
    title.textContent = on ? 'History' : 'Recent Tasks';
    hist.textContent = on ? 'Recent' : 'History';
    source.hidden = !on;
    list = []; body.replaceChildren(); csv.disabled = true; note.textContent = 'Loading…';
  }
  root.replaceChildren(
    make('header', {}, title, note, make('span', { className: 'grow' }), hist, csv, ...buttons),
    make('div', { className: 'vctscroll' }, make('table', { className: 'grid' }, make('thead', {}, make('tr', {}, ...COLS.map(c => make('th', { textContent: c })), source)), body)));

  async function refresh() {
    const mine = ++run;
    clearTimeout(timer);
    let errors = [];
    try {
      const got = await api.vcenter.tasks(ids());
      if (mine !== run) return;
      hist.hidden = !got.history;
      if (past && !got.history) setPast(false); // turned off in Settings
      const rows = past ? await api.vcenter.history() : got.tasks;
      if (mine !== run) return;
      list = rows;
      errors = got.errors;
      body.replaceChildren(...list.map(t => make('tr', { className: t.state }, ...(past ? [...values(t), t.source] : values(t)).map(v => make('td', { textContent: v, title: v })))));
      csv.disabled = !list.length;
    } catch (e) { errors = [String(e.message || e)]; }
    if (mine !== run) return;
    note.textContent = errors.join(' · ') || (list.length ? '' : past ? 'No history yet.' : 'No recent tasks.');
    timer = setTimeout(refresh, 5000);
  }
  return {
    start() { if (timer === null) { note.textContent = 'Loading…'; timer = 0; refresh(); } },
    stop() { if (timer === null) return; run++; clearTimeout(timer); timer = null; api.vcenter.tasksStop(); },
  };
}
