// vCenter over the vSphere Automation REST API (vCenter 7.0U2+), main process only. No SDK.
// vCenter certificates are usually signed by its own CA, so trust is the fingerprint the user approved:
// the TLS socket is checked against it BEFORE anything (above all the login) is written to it.
const http = require('node:http');
const net = require('node:net');
const tls = require('node:tls');

const TIMEOUT = 20e3;

// "vc.example.com", "vc:8443" or a pasted https://vc/ui/… address → { host, port }
function parseAddress(input) {
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(input = String(input || '').trim()) ? input : `https://${input}`); } catch { u = null; }
  if (!u?.hostname || u.protocol !== 'https:' || u.username || u.password) throw new Error('Enter the vCenter host name or IP address, e.g. vcenter.example.com');
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || 443 };
}

function openSocket({ host, port }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host });
    socket.setTimeout(TIMEOUT, () => socket.destroy(new Error(`${host} did not answer in ${TIMEOUT / 1000} s`)));
    socket.once('error', reject);
    socket.once('secureConnect', () => resolve(socket));
  });
}

// SHA-256 of the certificate the address presents now. Sends nothing.
async function fingerprint(addr) {
  const socket = await openSocket(addr);
  const print = socket.getPeerCertificate().fingerprint256;
  socket.destroy();
  if (!print) throw new Error(`${addr.host} sent no certificate`);
  return print;
}

// Connections for one session, each checked against the approved certificate before HTTP gets the socket.
function pinnedAgent(vc) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 6 });
  agent.createConnection = (_opts, done) => {
    openSocket(vc).then(socket => {
      if (socket.getPeerCertificate().fingerprint256 === vc.fingerprint) return done(null, socket);
      socket.destroy();
      done(new Error(`The certificate of ${vc.host} changed. Nothing was sent. Edit this vCenter to review the new certificate.`));
    }, done);
  };
  return agent;
}

// One request → parsed JSON (null for an empty reply).
function request(agent, vc, method, path, headers = {}, send) {
  const data = send === undefined ? '' : JSON.stringify(send);
  return new Promise((resolve, reject) => {
    const req = http.request({
      agent, method, path,
      headers: { Host: `${net.isIPv6(vc.host) ? `[${vc.host}]` : vc.host}:${vc.port}`, Accept: 'application/json', 'Content-Length': Buffer.byteLength(data), ...(data && { 'Content-Type': 'application/json' }), ...headers },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch { /* an HTML error page */ }
        if (res.statusCode >= 200 && res.statusCode < 300 && (body !== null || !text)) return resolve(body);
        const e = new Error(res.statusCode === 401 ? 'vCenter rejected the user name or password.'
          : body?.messages?.map(m => m.default_message?.slice(0, 200)).join(' ') // the first line is generic, the next ones name the bad field
            || (res.statusCode === 404 ? `${vc.host} has no vSphere REST API (vCenter 7.0U2 or later is needed).` : `vCenter error ${res.statusCode}`));
        e.type = body?.error_type || '';
        reject(e);
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

// Signs in, runs fn(call), and always signs out: vCenter limits the number of open sessions.
async function withSession(vc, password, fn) {
  const agent = pinnedAgent(vc);
  try {
    const basic = 'Basic ' + Buffer.from(`${vc.username}:${password}`).toString('base64');
    const token = await request(agent, vc, 'POST', '/api/session', { Authorization: basic });
    const call = (path, method = 'GET', send) => request(agent, vc, method, path, { 'vmware-api-session-id': String(token) }, send);
    try { return await fn(call); }
    finally { await call('/api/session', 'DELETE').catch(() => {}); }
  } finally { agent.destroy(); }
}

const vmRow = v => ({ id: v.vm, name: v.name, power: v.power_state, cpu: v.cpu_count ?? null, memMB: v.memory_size_MiB ?? null });
const id = v => encodeURIComponent(v);

// The "VMs and Templates" view: datacenters → VM folders → VMs. (Templates are not returned by this API.)
// ponytail: two requests per folder, six at a time; the VI JSON PropertyCollector does it in one if large sites find it slow.
function loadTree(vc, password) {
  return withSession(vc, password, async call => {
    const folder = async (fid, name) => {
      const [subs, vms] = await Promise.all([
        call(`/api/vcenter/folder?type=VIRTUAL_MACHINE&parent_folders=${id(fid)}`),
        call(`/api/vcenter/vm?folders=${id(fid)}`),
      ]);
      return { id: fid, name, folders: await Promise.all(subs.map(f => folder(f.folder, f.name))), vms: vms.map(vmRow) };
    };
    return Promise.all((await call('/api/vcenter/datacenter')).map(async d => {
      const { vm_folder } = await call(`/api/vcenter/datacenter/${id(d.datacenter)}`);
      return { ...await folder(vm_folder, d.name), id: d.datacenter, folder: vm_folder }; // folder: where a clone can be put
    }));
  });
}

// start / stop / reset / suspend act on the virtual hardware; shutdown / reboot ask the guest (VMware Tools).
const POWER = { start: 'power', stop: 'power', reset: 'power', suspend: 'power', shutdown: 'guest/power', reboot: 'guest/power' };
async function power(vc, password, vm, action) {
  if (!Object.hasOwn(POWER, action)) throw new Error('Unknown power action');
  await withSession(vc, password, call => call(`/api/vcenter/vm/${id(vm)}/${POWER[action]}?action=${action}`, 'POST'));
}

// What the list does not carry. ip / hostName need VMware Tools running in the guest.
function vmInfo(vc, password, vm) {
  return withSession(vc, password, async call => {
    const hw = await call(`/api/vcenter/vm/${id(vm)}`);
    const guest = await call(`/api/vcenter/vm/${id(vm)}/guest/identity`).catch(() => null);
    return {
      os: hw?.guest_OS || '', windows: /win/i.test(guest?.family || hw?.guest_OS || ''),
      ip: guest?.ip_address || '', hostName: guest?.host_name || '',
    };
  });
}

// ---------- cloning (same rules as tools_n_scripts/vm_revert/clone_vms.py) ----------
// Valid guest hostname from a VM name. Windows allows 15 characters: keep the tail, where clone numbers differ.
function hostnameFor(vmName, windows) {
  const h = String(vmName).replace(/[^A-Za-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
  const limit = windows ? 15 : 63;
  return h.length > limit ? h.slice(0, limit - 6).replace(/-+$/, '') + h.slice(-6) : h;
}

const nameTaken = async (call, name) => (await call(`/api/vcenter/vm?names=${id(name)}`)).length > 0;
// <prefix>N from `start` on: the first one that no VM has (and that `skip` does not hold).
async function freeName(call, prefix, start, skip) {
  for (let n = start; n < start + 1000; n++) {
    const name = prefix.slice(0, 80 - String(n).length) + n; // vCenter names: 80 characters
    if (!skip.has(name.toLowerCase()) && !await nameTaken(call, name)) return name;
  }
  throw new Error(`No free name for ${prefix}`);
}
// count names that are free now.
function cloneNames(vc, password, prefix, count = 1, start = 1) {
  return withSession(vc, password, async call => {
    const taken = new Set(), out = [];
    while (out.length < count) {
      const name = await freeName(call, prefix, start, taken);
      taken.add(name.toLowerCase());
      out.push(name);
    }
    return out;
  });
}

const customSpecs = (vc, password) => withSession(vc, password, async call => (await call('/api/vcenter/guest/customization-specs')).map(s => s.name).sort());

// Built-in customization: sysprep (new SID) or Linux prep, this hostname, DHCP on every NIC.
function autoSpec({ windows, hostname, adminPassword, timeZone, nics }) {
  const computer_name = { type: 'FIXED', fixed_name: hostname };
  return {
    configuration_spec: windows ? {
      windows_config: {
        reboot: 'REBOOT',
        sysprep: {
          user_data: { computer_name, full_name: 'Administrator', organization: 'Lab', product_key: '' },
          domain: { type: 'WORKGROUP', workgroup: 'WORKGROUP' },
          gui_unattended: { auto_logon: false, auto_logon_count: 0, time_zone: timeZone, password: adminPassword },
        },
      },
    } : { linux_config: { hostname: computer_name, domain: 'localdomain' } },
    global_DNS_settings: {}, // this exact case: vCenter rejects global_dns_settings, whatever its docs say
    interfaces: Array.from({ length: nics }, () => ({ adapter: { ipv4: { type: 'DHCP' } } })),
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitTask(call, task, onProgress, pollMs) {
  for (;;) {
    const t = await call(`/api/cis/tasks/${id(task)}`);
    if (t.status === 'SUCCEEDED') return t.result;
    if (t.status === 'FAILED') throw new Error(t.error?.messages?.[0]?.default_message || t.result?.messages?.[0]?.default_message || 'The clone task failed');
    onProgress(Number(t.progress?.completed) || 0);
    await sleep(pollMs);
  }
}

// Sets the guest customization of a powered-off VM; it runs at the next power on.
async function customize(call, base, o, name, nics) {
  if (o.customize === 'spec') await call(`${base}/guest/customization`, 'PUT', { name: o.spec });
  if (o.customize !== 'auto') return;
  const windows = /win/i.test((await call(base)).guest_OS || '');
  if (windows && !o.adminPassword) throw new Error('A Windows Administrator password is needed for sysprep');
  await call(`${base}/guest/customization`, 'PUT', {
    spec: autoSpec({ windows, hostname: hostnameFor(name, windows), adminPassword: o.adminPassword, timeZone: Number(o.timeZone) || 135, nics }),
  });
}

// Customizes existing powered-off VMs ([{ id, name }]) in one session → [{ name, error }] ('' = done).
function customizeMany(vc, password, vms, o, onItem = () => {}) {
  return withSession(vc, password, async call => {
    const out = [], hosts = new Map(); // hostname -> the VM that has it (Windows cuts names to 15 characters)
    for (const [i, v] of vms.entries()) {
      onItem(i, 'busy');
      let step = 'guest customization';
      try {
        const base = `/api/vcenter/vm/${id(v.id)}`;
        if (o.customize === 'auto') {
          const host = hostnameFor(v.name, /win/i.test((await call(base)).guest_OS || '')).toLowerCase();
          if (hosts.has(host)) throw new Error(`hostname ${host} clashes with ${hosts.get(host)}`);
          hosts.set(host, v.name);
        }
        await customize(call, base, o, v.name, (await call(`${base}/hardware/ethernet`)).length);
        step = 'power on';
        if (o.powerOn) await call(`${base}/power?action=start`, 'POST');
        out.push({ name: v.name, error: '' });
      } catch (e) { out.push({ name: v.name, error: `${step} failed: ${e.message}` }); }
      onItem(i, 'end', out.at(-1).error);
    }
    return out;
  });
}

// Clone `source` as `name` with its own placement and storage (folder: only if another one is wanted).
// customize: 'none' (identical copy), 'auto' (autoSpec) or 'spec' (the vCenter customization spec `spec`).
// The clone is made powered off so its MAC and guest settings can be fixed, then powered on.
function cloneVm(vc, password, o, onProgress = () => {}, pollMs = 2000) {
  return withSession(vc, password, async call => {
    if (await nameTaken(call, o.name)) throw new Error(`A VM named ${o.name} already exists`);
    const task = await call('/api/vcenter/vm?action=clone&vmw-task=true', 'POST', {
      source: o.source, name: o.name, power_on: false, ...(o.folder && { placement: { folder: o.folder } }),
    });
    // a task names the VM "vm-12:<vCenter instance uuid>"; the /api/vcenter paths want "vm-12"
    const vm = String(await waitTask(call, task, onProgress, pollMs)).split(':')[0];
    const base = `/api/vcenter/vm/${id(vm)}`;
    let step = 'setting the MAC address';
    try {
      // a manual MAC is copied as is: give the clone a generated one
      const nics = await call(`${base}/hardware/ethernet`);
      for (const { nic } of nics) {
        const path = `${base}/hardware/ethernet/${id(nic)}`;
        if ((await call(path)).mac_type === 'MANUAL') await call(path, 'PATCH', { mac_type: 'GENERATED' });
      }
      step = 'guest customization';
      await customize(call, base, o, o.name, nics.length);
      step = 'power on';
      if (o.powerOn) await call(`${base}/power?action=start`, 'POST');
    } catch (e) { throw new Error(`${o.name} was created and left powered off, but ${step} failed: ${e.message}`); }
    return { id: vm };
  });
}

// One power action on several VMs ([{ id, name }]) in one session → [{ name, error }] ('' = done).
async function powerMany(vc, password, vms, action, onItem = () => {}) {
  if (!Object.hasOwn(POWER, action)) throw new Error('Unknown power action');
  return withSession(vc, password, async call => {
    const out = [];
    for (const [i, v] of vms.entries()) {
      onItem(i, 'busy');
      try { await call(`/api/vcenter/vm/${id(v.id)}/${POWER[action]}?action=${action}`, 'POST'); out.push({ name: v.name, error: '' }); }
      catch (e) { out.push({ name: v.name, error: e.message }); }
      onItem(i, 'end', out.at(-1).error);
    }
    return out;
  });
}

module.exports = { pinnedAgent, powerMany, parseAddress, fingerprint, loadTree, power, vmInfo, hostnameFor, cloneNames, customSpecs, cloneVm, customizeMany };
