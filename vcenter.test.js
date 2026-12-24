const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseAddress, fingerprint, loadTree, power, vmInfo, hostnameFor, cloneNames, cloneVm, customizeMany } = require('./vcenter');

test('parseAddress', () => {
  assert.deepStrictEqual(parseAddress(' vc.lab '), { host: 'vc.lab', port: 443 });
  assert.deepStrictEqual(parseAddress('https://vc.lab:8443/ui/'), { host: 'vc.lab', port: 8443 });
  assert.deepStrictEqual(parseAddress('[fd00::1]:444'), { host: 'fd00::1', port: 444 });
  for (const bad of ['', 'http://vc', 'https://a:b@vc']) assert.throws(() => parseAddress(bad), /vCenter host/);
});

// A throwaway self-signed certificate, made at test time so no key is committed.
function selfSigned() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-'));
  const key = path.join(dir, 'k.pem'), cert = path.join(dir, 'c.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=vc'], { stdio: 'ignore' });
  const out = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

async function fakeVcenter(t) {
  const seen = [], sent = {};
  const vm = n => ({ vm: `vm-${n}`, name: `web${n}`, power_state: 'POWERED_ON', cpu_count: 2, memory_size_MiB: 4096 });
  const routes = {
    'GET /api/vcenter/datacenter': [{ datacenter: 'dc-1', name: 'DC' }],
    'GET /api/vcenter/datacenter/dc-1': { vm_folder: 'root' },
    'GET /api/vcenter/folder?type=VIRTUAL_MACHINE&parent_folders=root': [{ folder: 'f1', name: 'prod' }],
    'GET /api/vcenter/folder?type=VIRTUAL_MACHINE&parent_folders=f1': [],
    'GET /api/vcenter/vm?folders=root': [vm(1)],
    'GET /api/vcenter/vm?folders=f1': [vm(2)],
    'GET /api/vcenter/vm/vm-1': { guest_OS: 'WINDOWS_SERVER_2021' },
    'GET /api/vcenter/vm?names=web1_clone_1': [vm(9)],
    'GET /api/vcenter/vm?names=web1_clone_2': [],
    'GET /api/vcenter/vm?names=web1_clone_3': [],
    'GET /api/cis/tasks/task-1': { status: 'SUCCEEDED', result: 'vm-7:e6278b94-2663-42b0-83fa-feef9b537a55' }, // as a real vCenter answers
    'GET /api/vcenter/vm/vm-7': { guest_OS: 'WINDOWS_SERVER_2021' },
    'GET /api/vcenter/vm/vm-7/hardware/ethernet': [{ nic: '4000' }],
    'GET /api/vcenter/vm/vm-7/hardware/ethernet/4000': { mac_type: 'MANUAL' },
  };
  const server = https.createServer(selfSigned(), (req, res) => {
    const line = `${req.method} ${req.url}`;
    seen.push(line);
    const reply = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(body === undefined ? '' : JSON.stringify(body));
    if (line === 'POST /api/session') {
      return req.headers.authorization === 'Basic ' + Buffer.from('admin:pw').toString('base64') ? reply(201, 'tok') : reply(401, {});
    }
    if (req.headers['vmware-api-session-id'] !== 'tok') return reply(401, {});
    if (req.method !== 'GET') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        if (body) sent[line] = JSON.parse(body);
        if (req.url.startsWith('/api/vcenter/vm?action=clone')) return reply(202, 'task-1');
        reply(204);
      });
      return;
    }
    if (req.url.endsWith('/guest/identity')) return reply(503, {}); // no VMware Tools
    return routes[line] ? reply(200, routes[line]) : reply(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const addr = { host: '127.0.0.1', port: server.address().port };
  return { seen, sent, vc: { ...addr, username: 'admin', fingerprint: await fingerprint(addr) } };
}

test('loads datacenters, folders and VMs, then signs out', async t => {
  const { vc, seen } = await fakeVcenter(t);
  const [dc] = await loadTree(vc, 'pw');
  assert.deepStrictEqual([dc.id, dc.name, dc.vms.map(v => v.name), dc.folders.map(f => [f.name, f.vms.map(v => v.name)])],
    ['dc-1', 'DC', ['web1'], [['prod', ['web2']]]]);
  assert.strictEqual(seen.at(-1), 'DELETE /api/session');
});

test('power actions go to the hardware or the guest', async t => {
  const { vc, seen } = await fakeVcenter(t);
  await power(vc, 'pw', 'vm-1', 'stop');
  await power(vc, 'pw', 'vm-1', 'shutdown');
  assert.ok(seen.includes('POST /api/vcenter/vm/vm-1/power?action=stop'));
  assert.ok(seen.includes('POST /api/vcenter/vm/vm-1/guest/power?action=shutdown'));
  await assert.rejects(power(vc, 'pw', 'vm-1', 'destroy'), /Unknown/);
});

test('VM info without VMware Tools has no address', async t => {
  const { vc } = await fakeVcenter(t);
  assert.deepStrictEqual(await vmInfo(vc, 'pw', 'vm-1'), { os: 'WINDOWS_SERVER_2021', windows: true, ip: '', hostName: '' });
});

test('wrong password', async t => {
  const { vc } = await fakeVcenter(t);
  await assert.rejects(loadTree(vc, 'nope'), /user name or password/);
});

test('a different certificate gets no request at all', async t => {
  const { vc, seen } = await fakeVcenter(t);
  await assert.rejects(loadTree({ ...vc, fingerprint: 'AA:BB' }, 'pw'), /certificate .* changed/);
  assert.deepStrictEqual(seen, []);
});

test('clone names skip the ones in use', async t => {
  const { vc } = await fakeVcenter(t);
  assert.deepStrictEqual(await cloneNames(vc, 'pw', 'web1_clone_', 2), ['web1_clone_2', 'web1_clone_3']);
});

test('hostnames fit Windows and keep the number', () => {
  assert.strictEqual(hostnameFor('web1_clone_2', true), 'web1-clone-2');
  assert.strictEqual(hostnameFor('Indigo-Win11-003', true), 'Indigo-Wi11-003');
});

test('clone: powered off, new MAC, sysprep, then power on', async t => {
  const { vc, seen, sent } = await fakeVcenter(t);
  await cloneVm(vc, 'pw', { source: 'vm-1', name: 'web1_clone_2', customize: 'auto', adminPassword: 'x', powerOn: true }, undefined, 1);
  assert.deepStrictEqual(sent['POST /api/vcenter/vm?action=clone&vmw-task=true'], { source: 'vm-1', name: 'web1_clone_2', power_on: false });
  assert.deepStrictEqual(sent['PATCH /api/vcenter/vm/vm-7/hardware/ethernet/4000'], { mac_type: 'GENERATED' });
  const spec = sent['PUT /api/vcenter/vm/vm-7/guest/customization'].spec;
  assert.strictEqual(spec.configuration_spec.windows_config.sysprep.user_data.computer_name.fixed_name, 'web1-clone-2');
  assert.deepStrictEqual(spec.global_DNS_settings, {});
  assert.deepStrictEqual(spec.interfaces, [{ adapter: { ipv4: { type: 'DHCP' } } }]);
  assert.strictEqual(seen.at(-2), 'POST /api/vcenter/vm/vm-7/power?action=start');
});

test('clone without a Windows password is left powered off', async t => {
  const { vc, seen } = await fakeVcenter(t);
  await assert.rejects(cloneVm(vc, 'pw', { source: 'vm-1', name: 'web1_clone_2', customize: 'auto', powerOn: true }, undefined, 1), /left powered off, but guest customization failed.*password/);
  assert.ok(!seen.some(l => l.includes('action=start')));
});

test('customize existing VMs: spec then power on, a failure is reported per VM', async t => {
  const { vc, seen, sent } = await fakeVcenter(t);
  const out = await customizeMany(vc, 'pw', [{ id: 'vm-7', name: 'web1_clone_2' }, { id: 'vm-99', name: 'gone' }],
    { customize: 'auto', adminPassword: 'x', powerOn: true });
  assert.strictEqual(out[0].error, '');
  assert.match(out[1].error, /guest customization failed/);
  assert.strictEqual(sent['PUT /api/vcenter/vm/vm-7/guest/customization'].spec.configuration_spec.windows_config.sysprep.user_data.computer_name.fixed_name, 'web1-clone-2');
  assert.ok(seen.includes('POST /api/vcenter/vm/vm-7/power?action=start'));
  assert.ok(!seen.includes('POST /api/vcenter/vm/vm-99/power?action=start'));
});
