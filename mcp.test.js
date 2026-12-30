const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { serve, handle, findServer } = require('./mcp');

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
