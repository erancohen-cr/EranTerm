const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { fingerprint } = require('./vcenter');
const { createFolder, moveInto, parseXml, list, run, recentTasks, closeFeeds } = require('./vsnap');

const envelope = body => `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`;
const val = xml => envelope(`<RetrievePropertiesExResponse xmlns="urn:vim25"><returnval><objects><obj type="x">1</obj><propSet><name>p</name><val>${xml}</val></propSet></objects></returnval></RetrievePropertiesExResponse>`);
const node = (id, name, kids = '') => `<snapshot type="VirtualMachineSnapshot">${id}</snapshot><name>${name}</name><description>a &amp; b</description><createTime>2026-12-24T10:00:00Z</createTime><state>poweredOn</state>${kids}`;

async function fakeVcenter(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-'));
  const key = path.join(dir, 'k.pem'), cert = path.join(dir, 'c.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=vc'], { stdio: 'ignore' });
  const seen = [];
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const method = /<soapenv:Body><(\w+)/.exec(body)[1];
      seen.push({ method, body, cookie: req.headers.cookie });
      if (method === 'Login') {
        if (!body.includes('<password>p&#38;w</password>')) return res.writeHead(500).end(envelope('<soapenv:Fault><faultstring>Cannot complete login</faultstring></soapenv:Fault>'));
        return res.writeHead(200, { 'Set-Cookie': 'vmware_soap_session="s1"; Path=/' }).end(envelope('<LoginResponse/>'));
      }
      if (method === 'RetrievePropertiesEx') {
        if (body.includes('TraversalSpec')) return res.end(envelope(`<RetrievePropertiesExResponse><returnval><objects><obj type="Task">task-9</obj><propSet><name>info</name><val><name>PowerOnVM_Task</name><entityName>web1</entityName><state>running</state><progress>40</progress><reason><userName>VSPHERE\\eran</userName></reason><queueTime>2026-12-24T10:00:00Z</queueTime></val></propSet></objects></returnval></RetrievePropertiesExResponse>`));
        if (body.includes('<pathSet>guest</pathSet>')) return res.end(val(`<toolsRunningStatus>${body.includes('vm-off') ? 'guestToolsNotRunning' : 'guestToolsRunning'}</toolsRunningStatus><guestFamily>${body.includes('vm-win') ? 'windowsGuest' : 'linuxGuest'}</guestFamily>`));
        if (body.includes('<pathSet>config.uuid</pathSet>')) return res.end(val('4225e1a3-1111-2222-3333-44ab3fa9c21b'));
        if (body.includes('GuestOperationsManager')) return res.end(val('pm-1'));
        if (body.includes('<type>Task</type>')) return res.end(val('<state>success</state>'));
        if (body.includes('vm-none')) return res.end(envelope('<RetrievePropertiesExResponse/>'));
        return res.end(val(`<currentSnapshot type="VirtualMachineSnapshot">snapshot-2</currentSnapshot><rootSnapshotList>${node('snapshot-1', 'base', `<childSnapshotList>${node('snapshot-2', 'patched')}</childSnapshotList>`)}</rootSnapshotList>`));
      }
      if (method === 'ListProcessesInGuest') return res.end(envelope('<ListProcessesInGuestResponse><returnval><pid>7</pid><endTime>2026-12-24T10:00:01Z</endTime><exitCode>0</exitCode></returnval></ListProcessesInGuestResponse>'));
      res.end(envelope(`<${method}Response><returnval type="Task">task-1</returnval></${method}Response>`));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const addr = { host: '127.0.0.1', port: server.address().port };
  return { seen, vc: { ...addr, username: 'admin', fingerprint: await fingerprint(addr) } };
}

test('parseXml keeps nesting, drops prefixes and reads entities', () => {
  const root = parseXml('<a:x><y t="1">A &lt;&#66;&#x43;</y><z/></a:x>');
  assert.deepStrictEqual([root.kids[0].tag, root.kids[0].kids.map(k => [k.tag, k.text])], ['x', [['y', 'A <BC'], ['z', '']]]);
});

test('lists the snapshot tree', async t => {
  const { vc, seen } = await fakeVcenter(t);
  assert.deepStrictEqual((await list(vc, 'p&w', 'vm-1')).map(s => [s.id, s.name, s.depth, s.current, s.memory, s.description]),
    [['snapshot-1', 'base', 0, false, true, 'a & b'], ['snapshot-2', 'patched', 1, true, true, 'a & b']]);
  assert.strictEqual(seen.at(-1).method, 'Logout');
  assert.strictEqual(seen.at(-1).cookie, 'vmware_soap_session="s1"');
});

test('takes a snapshot with memory, and reports per VM', async t => {
  const { vc, seen } = await fakeVcenter(t);
  const out = await run(vc, 'p&w', [{ id: 'vm-1', name: 'a' }], { action: 'take', name: '<x>', description: 'd', memory: true }, 1);
  assert.deepStrictEqual(out, [{ name: 'a', error: '' }]);
  const { body } = seen.find(s => s.method === 'CreateSnapshot_Task');
  assert.match(body, /<name>&#60;x&#62;<\/name>.*<memory>true<\/memory>/);
});

test('rollback skips a VM without snapshots and goes on', async t => {
  const { vc, seen } = await fakeVcenter(t);
  const out = await run(vc, 'p&w', [{ id: 'vm-none', name: 'bare' }, { id: 'vm-1', name: 'a' }], { action: 'revertLast' }, 1);
  assert.deepStrictEqual(out, [{ name: 'bare', error: 'It has no snapshot' }, { name: 'a', error: '' }]);
  assert.strictEqual(seen.filter(s => s.method === 'RevertToCurrentSnapshot_Task').length, 1);
});

test('login fault and unknown action', async t => {
  const { vc } = await fakeVcenter(t);
  await assert.rejects(list(vc, 'bad', 'vm-1'), /Cannot complete login/);
  await assert.rejects(run(vc, 'p&w', [], { action: 'destroy' }), /Unknown/);
});

test('reads recent tasks over one session', async t => {
  const { vc, seen } = await fakeVcenter(t);
  t.after(closeFeeds);
  const [task] = await recentTasks(vc, 'p&w');
  assert.deepStrictEqual([task.task, task.target, task.status, task.user], ['Power On VM', 'web1', 'In progress 40%', 'VSPHERE\\eran']);
  await recentTasks(vc, 'p&w');
  assert.strictEqual(seen.filter(s => s.method === 'Login').length, 1);
});

test('a refused password is tried once', async t => {
  const { vc, seen } = await fakeVcenter(t);
  t.after(closeFeeds);
  for (let i = 0; i < 3; i++) await assert.rejects(recentTasks(vc, 'bad'), /login/);
  assert.strictEqual(seen.filter(s => s.method === 'Login').length, 1);
});

test('renames a guest, and refuses names that do not fit', async t => {
  const { vc, seen } = await fakeVcenter(t);
  const vms = [['vm-1', 'web-01'], ['vm-2', 'a; rm -rf /'], ['vm-off', 'db'], ['vm-win', 'a-name-too-long-for-windows']]
    .map(([id, newName]) => ({ id, name: id, newName }));
  const out = await run(vc, 'p&w', vms, { action: 'rename', user: 'root', password: 's<ecret', restart: true }, 1);
  assert.deepStrictEqual(out.map(r => !r.error), [true, false, false, false]);
  const started = seen.filter(s => s.method === 'StartProgramInGuest');
  assert.strictEqual(started.length, 1);
  assert.match(started[0].body, /hostnamectl set-hostname web-01 &#38;&#38; shutdown -r \+1/);
  assert.match(started[0].body, /<password>s&#60;ecret<\/password>/);
});

test('names guests after their VM or UUID, and refuses a repeat', async t => {
  const { vc } = await fakeVcenter(t);
  const names = async (naming, vms) => {
    const items = vms.map(([id, name]) => ({ id, name, newName: '' }));
    const out = await run(vc, 'p&w', items, { action: 'rename', naming, user: 'root', password: 'x' }, 1);
    return items.map((v, i) => (out[i].error ? 'refused' : v.newName));
  };
  assert.deepStrictEqual(await names('vm', [['vm-1', 'web_1'], ['vm-win', 'Indigo-Win11-003']]), ['web-1', 'Indigo-Wi11-003']);
  assert.deepStrictEqual(await names('auto', [['vm-1', 'a'], ['vm-win', 'b']]), ['linux-3fa9c21b', 'win-3fa9c21b']);
  assert.deepStrictEqual((await names('auto', [['vm-1', 'a'], ['vm-2', 'b']])).sort(), ['linux-3fa9c21b', 'refused']);
});

test('renames a VM, with the name escaped', async t => {
  const { vc, seen } = await fakeVcenter(t);
  assert.deepStrictEqual(await run(vc, 'p&w', [{ id: 'vm-1', name: 'a', newName: 'b <2>' }], { action: 'renameVm' }, 1), [{ name: 'a', error: '' }]);
  assert.match(seen.find(s => s.method === 'Rename_Task').body, /<_this type="VirtualMachine">vm-1<\/_this><newName>b &#60;2&#62;<\/newName>/);
});

test('creates a folder under a parent', async t => {
  const { vc, seen } = await fakeVcenter(t);
  assert.strictEqual(await createFolder(vc, 'p&w', 'group-v3', 'a & b'), 'task-1');
  assert.match(seen.find(s => s.method === 'CreateFolder').body, /<_this type="Folder">group-v3<\/_this><name>a &#38; b<\/name>/);
});

test('reports each VM as a task goes, and moves one VM', async t => {
  const { vc, seen } = await fakeVcenter(t), got = [];
  await run(vc, 'p&w', [{ id: 'vm-1', name: 'a' }], { action: 'move', dest: 'group-v3' }, 1, (...step) => got.push(step));
  assert.deepStrictEqual(got, [[0, 'busy'], [0, 'end', '']]);
  assert.match(seen.find(s => s.method === 'MoveIntoFolder_Task').body, /group-v3<\/_this><list type="VirtualMachine">vm-1<\/list>/);
});

test('moves VMs and folders into a folder', async t => {
  const { vc, seen } = await fakeVcenter(t);
  await moveInto(vc, 'p&w', 'group-v3', [{ id: 'vm-1' }, { id: 'group-v9', folder: true }], 1);
  assert.match(seen.find(s => s.method === 'MoveIntoFolder_Task').body,
    /<_this type="Folder">group-v3<\/_this><list type="VirtualMachine">vm-1<\/list><list type="Folder">group-v9<\/list>/);
});

test('parseXml keeps the xsi:type that tells events apart', () => {
  const [event] = parseXml('<returnval xsi:type="VmClonedEvent"><sourceVm><name>base</name></sourceVm></returnval>').kids;
  assert.strictEqual(event.type, 'VmClonedEvent');
});
