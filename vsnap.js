// What vCenter's REST API lacks, over its SOAP API (/sdk, same as pyVmomi): snapshots, recent tasks, renaming a VM, and
// renaming a guest's hostname through VMware Tools.
// Connections are pinned to the approved certificate by vcenter.js.
const http = require('node:http');
const net = require('node:net');
const { pinnedAgent, hostnameFor } = require('./vcenter');

const escape = s => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`);
const unescape = s => s.replace(/&(#x?[0-9a-f]+|lt|gt|amp|quot|apos);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(Number(e[1] === 'x' ? `0${e.slice(1)}` : e.slice(1)))
  : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]));

// ponytail: reads vCenter's own well-formed replies only (no CDATA, no '>' inside attributes).
function parseXml(xml) {
  const root = { tag: '', kids: [], text: '' }, stack = [root];
  for (const [, close, open, attrs, selfClose, text] of xml.matchAll(/<\?[^>]*\?>|<\/([^>\s]+)\s*>|<([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g)) {
    if (open) {
      const node = { tag: open.replace(/^.*:/, ''), kids: [], text: '' };
      const type = /\bxsi:type="(?:\w+:)?(\w+)"/.exec(attrs);
      if (type) node.type = type[1]; // which kind of event this is
      stack.at(-1).kids.push(node);
      if (!selfClose) stack.push(node);
    } else if (close) stack.pop();
    else if (text) stack.at(-1).text += unescape(text);
  }
  return root;
}
const all = (node, tag) => (node?.kids || []).filter(k => k.tag === tag);
const one = (node, ...path) => path.reduce((n, tag) => all(n, tag)[0], node);
const str = (node, ...path) => one(node, ...path)?.text.trim() || '';

function post(agent, vc, xml, cookie) {
  const body = '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + `<soapenv:Body>${xml}</soapenv:Body></soapenv:Envelope>`;
  return new Promise((resolve, reject) => {
    const req = http.request({
      agent, method: 'POST', path: '/sdk',
      headers: {
        Host: `${net.isIPv6(vc.host) ? `[${vc.host}]` : vc.host}:${vc.port}`, 'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: '"urn:vim25/6.7"', 'Content-Length': Buffer.byteLength(body), ...(cookie && { Cookie: cookie }),
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const reply = one(parseXml(Buffer.concat(chunks).toString('utf8')), 'Envelope', 'Body');
        const fault = one(reply, 'Fault');
        if (fault) return reject(new Error(str(fault, 'faultstring') || 'vCenter refused the request'));
        if (res.statusCode !== 200 || !reply?.kids[0]) return reject(new Error(`vCenter error ${res.statusCode}`));
        resolve({ reply: reply.kids[0], cookie: (res.headers['set-cookie'] || [])[0]?.split(';')[0] });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

// Signs in → { call, property, task, close }. call(method, type, id, argsXml) → the reply element.
async function connect(vc, password, pollMs = 1000) {
  const agent = pinnedAgent(vc);
  const request = (method, type, moref, args = '', cookie) => post(agent, vc, `<${method} xmlns="urn:vim25"><_this type="${type}">${escape(moref)}</_this>${args}</${method}>`, cookie);
  let cookie;
  try {
    ({ cookie } = await request('Login', 'SessionManager', 'SessionManager', `<userName>${escape(vc.username)}</userName><password>${escape(password)}</password>`));
  } catch (e) { agent.destroy(); throw e; }
  const call = async (method, type, moref, args) => (await request(method, type, moref, args, cookie)).reply;
  const property = async (type, moref, path) => {
    const r = await call('RetrievePropertiesEx', 'PropertyCollector', 'propertyCollector',
      `<specSet><propSet><type>${type}</type><pathSet>${path}</pathSet></propSet><objectSet><obj type="${type}">${escape(moref)}</obj></objectSet></specSet><options/>`);
    return one(r, 'returnval', 'objects', 'propSet', 'val'); // undefined when the property is unset
  };
  const task = async reply => {
    const id = str(reply, 'returnval');
    for (;;) {
      const info = await property('Task', id, 'info');
      const state = str(info, 'state');
      if (state === 'success') return;
      if (state === 'error' || !state) throw new Error(str(info, 'error', 'localizedMessage') || 'The vCenter task failed');
      await new Promise(r => setTimeout(r, pollMs));
    }
  };
  const close = async () => {
    await call('Logout', 'SessionManager', 'SessionManager').catch(() => {});
    agent.destroy();
  };
  return { call, property, task, close, pollMs };
}
async function withSession(vc, password, fn, pollMs) {
  const api = await connect(vc, password, pollMs);
  try { return await fn(api); } finally { await api.close(); }
}

// ---------- recent tasks ----------
// 'PowerOnVM_Task' → 'Power On VM'
const taskName = info => (str(info, 'name') || str(info, 'descriptionId').split('.').pop())
  .replace(/_Task$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
const STATUS = { queued: 'Queued', running: 'In progress', success: 'Completed', error: 'Failed' };

async function readTasks(api) {
  const r = await api.call('RetrievePropertiesEx', 'PropertyCollector', 'propertyCollector',
    '<specSet><propSet><type>Task</type><pathSet>info</pathSet></propSet><objectSet><obj type="TaskManager">TaskManager</obj><skip>true</skip>'
    + '<selectSet xsi:type="TraversalSpec"><type>TaskManager</type><path>recentTask</path><skip>false</skip></selectSet></objectSet></specSet><options/>');
  return all(one(r, 'returnval'), 'objects').map(o => {
    const info = one(o, 'propSet', 'val'), state = str(info, 'state'), pct = str(info, 'progress'), why = str(info, 'error', 'localizedMessage');
    return {
      id: str(info, 'key'), task: taskName(info), target: str(info, 'entityName'), state,
      status: (STATUS[state] || state) + (state === 'running' && pct ? ` ${pct}%` : '') + (why ? `: ${why}` : ''),
      user: str(info, 'reason', 'userName') || 'System',
      queued: str(info, 'queueTime'), started: str(info, 'startTime'), completed: str(info, 'completeTime'),
    };
  });
}

// The panel asks every few seconds, so each vCenter keeps one session (not a sign-in per refresh in its event log).
const feeds = new Map(); // id + address + user -> Promise of a session
async function recentTasks(vc, password) {
  const key = JSON.stringify([vc.id, vc.host, vc.port, vc.username, vc.fingerprint]);
  for (let again = feeds.has(key); ; again = false) {
    if (!feeds.has(key)) feeds.set(key, connect(vc, password));
    const feed = feeds.get(key);
    try { return await readTasks(await feed); } catch (e) {
      // A refused password is not tried again every few seconds: SSO would lock the account.
      if (/login/i.test(e.message)) throw e;
      if (feeds.get(key) === feed) { feeds.delete(key); feed.then(f => f.close(), () => {}); }
      if (!again) throw e; // an expired session gets one new sign-in
    }
  }
}
function closeFeeds() {
  const open = [...feeds.values()];
  feeds.clear();
  return Promise.all(open.map(f => f.then(s => s.close(), () => {})));
}

// ---------- guest hostname ----------
const HOSTNAME = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
// Runs one program in the guest as `auth` and waits for it → its exit code.
async function runInGuest(api, vm, auth, program, args) {
  const manager = (await api.property('GuestOperationsManager', 'guestOperationsManager', 'processManager'))?.text.trim();
  const target = `<vm type="VirtualMachine">${escape(vm)}</vm>${auth}`;
  const pid = str(await api.call('StartProgramInGuest', 'GuestProcessManager', manager,
    `${target}<spec xsi:type="GuestProgramSpec"><programPath>${escape(program)}</programPath><arguments>${escape(args)}</arguments></spec>`), 'returnval');
  for (let i = 0; i < 90; i++) {
    const info = one(await api.call('ListProcessesInGuest', 'GuestProcessManager', manager, `${target}<pids>${escape(pid)}</pids>`), 'returnval');
    if (str(info, 'endTime')) return Number(str(info, 'exitCode'));
    await new Promise(r => setTimeout(r, api.pollMs));
  }
  throw new Error('The command did not finish in the guest');
}

async function rename(api, vm, o, item) {
  const guest = await api.property('VirtualMachine', vm, 'guest');
  if (str(guest, 'toolsRunningStatus') !== 'guestToolsRunning') throw new Error('VMware Tools is not running (the VM must be powered on, with Tools installed)');
  const family = str(guest, 'guestFamily'), windows = family === 'windowsGuest';
  let name = String(item.newName || '');
  if (o.naming === 'vm') name = hostnameFor(item.name, windows);
  if (o.naming === 'auto') { // OS type + the end of the BIOS UUID, which the guest sees as its hardware id
    const uuid = (await api.property('VirtualMachine', vm, 'config.uuid'))?.text.replace(/[^0-9a-f]/gi, '').toLowerCase() || '';
    if (uuid.length < 8) throw new Error('vCenter gives no UUID for this VM');
    name = `${windows ? 'win' : { linuxGuest: 'linux', darwinGuestFamily: 'mac' }[family] || 'vm'}-${uuid.slice(-8)}`;
  }
  item.newName = name; // for the audit log
  if (!HOSTNAME.test(name)) throw new Error(`“${name}” is not a valid hostname (letters, digits and “-”, up to 63)`);
  if (windows && (name.length > 15 || /^\d+$/.test(name))) throw new Error('A Windows name has up to 15 characters and not only digits');
  o.taken ||= new Set(); // names computed here can collide: truncated VM names, copied VMs
  if (o.taken.has(name.toLowerCase())) throw new Error(`Another VM already gets the name “${name}”`);
  o.taken.add(name.toLowerCase());
  const auth = `<auth xsi:type="NamePasswordAuthentication"><interactiveSession>false</interactiveSession><username>${escape(o.user)}</username><password>${escape(o.password)}</password></auth>`;
  // name passed HOSTNAME above, so it is safe inside these command lines
  const code = windows
    ? await runInGuest(api, vm, auth, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      `-NoProfile -NonInteractive -Command "try { Rename-Computer -NewName '${name}' -Force -ErrorAction Stop${o.restart ? '; shutdown.exe /r /t 10' : ''}; exit 0 } catch { exit 1 }"`)
    : await runInGuest(api, vm, auth, '/bin/sh', `-c "hostnamectl set-hostname ${name}${o.restart ? ' && shutdown -r +1' : ''}"`);
  if (code !== 0) throw new Error(`The guest refused (exit code ${code}). The account needs ${windows ? 'administrator' : 'root'} rights.`);
}

// Moves VMs and folders ([{ id, folder }]) into `dest`, as one vCenter task.
const moveInto = (vc, password, dest, items, pollMs) => withSession(vc, password, async api =>
  api.task(await api.call('MoveIntoFolder_Task', 'Folder', dest,
    items.map(i => `<list type="${i.folder ? 'Folder' : 'VirtualMachine'}">${escape(i.id)}</list>`).join(''))), pollMs);

// A new VM folder under `parent` → its id.
const createFolder = (vc, password, parent, name) => withSession(vc, password, async api =>
  str(await api.call('CreateFolder', 'Folder', parent, `<name>${escape(name)}</name>`), 'returnval'));

// A VM's snapshots as a flat list, parents before children.
async function readList(api, vm) {
  const info = await api.property('VirtualMachine', vm, 'snapshot');
  const current = str(info, 'currentSnapshot'), out = [];
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      const id = str(n, 'snapshot');
      out.push({
        id, depth, current: id === current, name: str(n, 'name'), description: str(n, 'description'),
        created: str(n, 'createTime'), memory: str(n, 'state') === 'poweredOn',
      });
      walk(all(n, 'childSnapshotList'), depth + 1);
    }
  };
  walk(all(info, 'rootSnapshotList'), 0);
  return out;
}
const list = (vc, password, vm) => withSession(vc, password, api => readList(api, vm));

// ---------- where a VM came from ----------
const ORIGIN_EVENTS = ['VmClonedEvent', 'VmDeployedEvent', 'CustomizationSucceeded', 'CustomizationFailed'];
// → { from: { kind: 'vm' | 'template', name } | null, custom: 'done' | 'failed' | 'pending' | 'none' }.
// vCenter keeps events for a limited time (30 days by default): from is null for older or new-made VMs.
const origin = (vc, password, vm) => withSession(vc, password, async api => {
  const events = all(await api.call('QueryEvents', 'EventManager', 'EventManager',
    `<filter><entity><entity type="VirtualMachine">${escape(vm)}</entity><recursion>self</recursion></entity>${ORIGIN_EVENTS.map(t => `<eventTypeId>${t}</eventTypeId>`).join('')}</filter>`), 'returnval')
    .sort((a, b) => str(a, 'createdTime').localeCompare(str(b, 'createdTime')));
  const made = events.find(e => e.type === 'VmClonedEvent' || e.type === 'VmDeployedEvent');
  const from = made ? made.type === 'VmDeployedEvent'
    ? { kind: 'template', name: str(made, 'srcTemplate', 'name') }
    : { kind: 'vm', name: str(made, 'sourceVm', 'name') } : null;
  const last = events.filter(e => e.type?.startsWith('Customization')).at(-1);
  if (last) return { from, custom: last.type === 'CustomizationSucceeded' ? 'done' : 'failed' };
  // set but not yet run: the guest record says so (vCenter 7.0U2 and later)
  const status = str(await api.property('VirtualMachine', vm, 'guest'), 'customizationInfo', 'customizationStatus');
  const custom = /SUCCEEDED/.test(status) ? 'done' : /FAILED/.test(status) ? 'failed' : /PENDING|RUNNING/.test(status) ? 'pending' : 'none';
  return { from, custom };
});

const VM = 'VirtualMachine', SNAP = 'VirtualMachineSnapshot';
const ACTIONS = {
  rename,
  move: async (api, vm, o) => api.task(await api.call('MoveIntoFolder_Task', 'Folder', o.dest, `<list type="VirtualMachine">${escape(vm)}</list>`)),
  renameVm: async (api, vm, _o, item) => api.task(await api.call('Rename_Task', VM, vm, `<newName>${escape(item.newName)}</newName>`)),
  take: async (api, vm, o) => api.task(await api.call('CreateSnapshot_Task', VM, vm,
    `<name>${escape(o.name)}</name><description>${escape(o.description)}</description><memory>${!!o.memory}</memory><quiesce>false</quiesce>`)),
  revertLast: async (api, vm) => {
    if (!(await readList(api, vm)).length) throw new Error('It has no snapshot');
    await api.task(await api.call('RevertToCurrentSnapshot_Task', VM, vm));
  },
  revert: async (api, _vm, o) => api.task(await api.call('RevertToSnapshot_Task', SNAP, o.snapshot)),
  edit: (api, _vm, o) => api.call('RenameSnapshot', SNAP, o.snapshot, `<name>${escape(o.name)}</name><description>${escape(o.description)}</description>`),
  delete: async (api, _vm, o) => api.task(await api.call('RemoveSnapshot_Task', SNAP, o.snapshot, '<removeChildren>false</removeChildren>')),
  deleteAll: async (api, vm) => api.task(await api.call('RemoveAllSnapshots_Task', VM, vm)),
};

// One action on each of vms ([{ id, name, newName? }]) in one session, four at a time → [{ name, error }] ('' = done).
async function run(vc, password, vms, options, pollMs, onItem = () => {}) {
  const action = Object.hasOwn(ACTIONS, options.action) && ACTIONS[options.action];
  if (!action) throw new Error('Unknown snapshot action');
  return withSession(vc, password, async api => {
    const out = [];
    let next = 0;
    const worker = async () => {
      while (next < vms.length) {
        const i = next++;
        onItem(i, 'busy');
        try { await action(api, vms[i].id, options, vms[i]); out[i] = { name: vms[i].name, error: '' }; }
        catch (e) { out[i] = { name: vms[i].name, error: e.message }; }
        onItem(i, 'end', out[i].error);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, vms.length) }, worker));
    return out;
  }, pollMs);
}

module.exports = { origin, createFolder, moveInto, parseXml, list, run, recentTasks, closeFeeds, HOSTNAME };
