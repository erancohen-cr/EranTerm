const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { serve, handle, findServer, capture } = require('./mcp');
const { EventEmitter } = require('node:events');

const ran = [];

const list = [
  { id: '1', name: 'web', host: '10.0.0.1', group: 'QA', environment: 'Local' },
  { id: '2', name: 'db', host: '10.0.0.2', group: 'Prod', environment: 'Local', noProbe: true },
  { id: '3', name: 'db', host: '10.0.0.3', group: 'QA', environment: 'Lab' },
];
let closed = 0;
const deps = {
  version: '1', list: () => list,
  probe: async () => ({ server: 'up' }),
  open: async () => ({ os: 'linux', close: () => closed++,
    osInfo: async () => 'Ubuntu 24.04',
    sh: async cmd => {
      ran.push(cmd);
      if (cmd.includes('docker ps')) throw new Error('permission denied while trying to connect to the docker.sock');
      return 'ok line\nbad line\n';
    },
    run: async name => {
      if (name === 'top') throw new Error('boom');
      return { cols: [], rows: Array.from({ length: 300 }, (_, i) => ({ name: `svc${i}` })) };
    } }),
};
const call = async (name, args) => {
  const r = (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, deps)).result;
  return r.isError ? r.content[0].text : JSON.parse(r.content[0].text);
};

test('finds one server by id, name or host, and refuses an ambiguous name', () => {
  assert.equal(findServer(list, 'WEB').id, '1');
  assert.equal(findServer(list, '10.0.0.3').id, '3');
  assert.throws(() => findServer(list, 'db'), /matches 2 servers/);
  assert.throws(() => findServer(list, 'nope'), /No server/);
});

test('list and status: scoped, and servers with checks off are not probed', async () => {
  assert.deepEqual((await call('list_servers', { group: 'qa' })).map(s => s.id), ['1', '3']);
  const st = await call('server_status', { servers: ['web', '2'] });
  assert.equal(st[0].server, 'up');
  assert.match(st[1].server, /turned off/);
});

test('details: rows capped and filtered, a failed section does not lose the others, session closed', async () => {
  const all = await call('server_details', { server: 'web', sections: ['services', 'top'] });
  assert.equal(all.services.rows.length, 200);
  assert.match(all.services.truncated, /of 300/);
  assert.equal(all.top.error, 'boom');
  assert.equal((await call('server_details', { server: 'web', sections: ['services'], filter: 'svc299' })).services.rows.length, 1);
  assert.equal(closed, 2);
  assert.match(await call('server_details', { server: 'web', sections: ['shell'] }), /Unknown section/);
});

test('logs: only allowed sources, saved paths quoted, container names checked', async () => {
  list[0].logPaths = ["/srv/app's.log"];
  assert.ok((await call('read_log', { server: 'web' })).sources.includes("/srv/app's.log"));
  assert.equal((await call('read_log', { server: 'web', source: "/srv/app's.log", lines: 5000, filter: 'BAD' })).text, 'bad line');
  assert.equal(ran.at(-1), "tail -n 1000 -- '/srv/app'\\''s.log'");
  const count = ran.length;
  for (const source of ['/etc/shadow', '/var/log/auth.log', 'docker:x; reboot', 'docker:-f']) {
    assert.match(await call('read_log', { server: 'web', source }), /Not an allowed log|Invalid container/);
  }
  assert.equal(ran.length, count);
  await call('read_log', { server: 'web', source: 'docker:api' });
  assert.match(ran.at(-1), /docker logs --tail 200 api 2>&1$/);
  assert.equal((await call('list_servers', {}))[0].logPaths, undefined);
});

test('bug report: one call, failed parts reported in place', async () => {
  const r = await call('bug_report', { server: 'web' });
  assert.equal(r.osInfo, 'Ubuntu 24.04');
  assert.match(r.containers.error, /without sudo/);
  assert.equal(r.top.error, 'boom');
  assert.deepEqual(r.failedServices, []);
  assert.match(r.recentErrors, /bad line/);
  assert.match(ran.at(-1), /journalctl -p err -n 50/);
});

test('running: off by default, approved first, saved scripts filled and fed to the shell', async () => {
  const asked = [], execs = [];
  let allow = false, on = false, opened = 0;
  Object.assign(deps, {
    canRun: () => on,
    approve: async (id, what) => { asked.push(what); return allow; },
    scripts: () => [
      { id: 'a', name: 'Disk', command: 'df -h {{DIR}}\necho {{ENV}}' },
      { id: 'b', name: 'Root', command: 'id', root: true },
    ],
    vars: () => ({ global: {}, env: { ENV: 'Lab' }, byKey: {} }),
  });
  const open = deps.open;
  deps.open = async () => { opened++; return { os: 'linux', close() {}, exec: async (...a) => { execs.push(a); return { exitCode: 0, output: 'ok' }; } }; };
  assert.match(await call('run_command', { server: 'web', command: 'id' }), /is off/);
  on = true;
  assert.match(await call('run_command', { server: 'web', command: 'id' }), /did not approve/);
  assert.equal(opened, 0); // refused: never connected
  for (const command of ['', 'echo a\u202eb', 'x\n'.repeat(40) + 'y']) await call('run_command', { server: 'web', command });
  assert.match(await call('run_script', { server: 'web', script: 'Root' }), /sudo/);
  assert.match(await call('run_script', { server: 'web', script: 'Disk' }), /without a value: DIR/);
  assert.equal(asked.length, 1);
  allow = true;
  assert.equal((await call('run_script', { server: 'web', script: 'disk', vars: { DIR: '/tmp' }, reason: 'check\nspace' })).output, 'ok');
  assert.deepEqual(execs[0], ['sh -s', 'df -h /tmp\necho Lab\n', 60]);
  assert.equal(asked.at(-1).reason, 'check space');
  deps.open = open;
});

test('capture: both streams, exit code, input closed, gives up after the time limit', async () => {
  const fake = finish => ({ exec: (cmd, cb) => {
    const s = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), end: () => finish && setImmediate(() => { s.emit('data', 'out\n'); s.stderr.emit('data', 'err\n'); s.emit('close', 2); }), close: () => s.emit('close') });
    cb(null, s);
  } });
  assert.deepEqual(await capture(fake(true), 'x', '', 5), { exitCode: 2, output: 'out\nerr\n' });
  assert.match((await capture(fake(false), 'x', '', 0.05)).timedOut, /stopped waiting/);
});

test('protocol: initialize, notifications, unknown method and tool', async () => {
  const init = await handle({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, deps);
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(await handle({ method: 'notifications/initialized' }, deps), null);
  assert.equal((await handle({ id: 2, method: 'nope' }, deps)).error.code, -32601);
  assert.equal((await handle({ id: 3, method: 'tools/call', params: { name: 'toString' } }, deps)).error.code, -32602);
});

test('http: needs the token, refuses browsers and foreign Host names', async () => {
  const server = serve({ port: 0, token: 'secret', deps });
  await new Promise(r => server.once('listening', r));
  const post = headers => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/mcp', method: 'POST', headers }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }));
  });
  const authorization = 'Bearer secret';
  try {
    assert.equal(await post({ authorization }), 200);
    assert.equal(await post({}), 401);
    assert.equal(await post({ authorization: 'Bearer wrong' }), 401);
    assert.equal(await post({ authorization, origin: 'http://evil.example' }), 403);
    assert.equal(await post({ authorization, host: 'evil.example' }), 403);
  } finally { server.close(); }
});
