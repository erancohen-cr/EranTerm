const test = require('node:test');
const assert = require('node:assert');
const { parsePs, parseStats, shortPorts, dockerErr, termCmd, dockerCmd, PS_CMD, actionCmd } = require('./docker');

const PS = [
  '{"Command":"\\"docker-entrypoint.s…\\"","CreatedAt":"2026-12-01 10:00:00 +0000 UTC","ID":"a1b2c3","Image":"postgres:16","Names":"db","Ports":"0.0.0.0:5432->5432/tcp, :::5432->5432/tcp","State":"running","Status":"Up 3 days (healthy)"}',
  '{"Command":"\\"nginx -g …\\"","ID":"d4e5f6","Image":"nginx","Names":"web","Ports":"","State":"exited","Status":"Exited (0) 2 hours ago"}',
  '{"ID":"0a0b0c","Image":"redis","Names":"cache,cache-alias","Ports":"6379/tcp","Status":"Up 5 minutes"}', // old docker: no State
  'WARNING: not json',
].join('\n');

test('docker ps: running first, by name; state, health and ports', () => {
  const list = parsePs(PS);
  assert.deepStrictEqual(list.map(c => c.name), ['cache', 'db', 'web']);
  const db = list.find(c => c.name === 'db');
  assert.strictEqual(db.state, 'running');
  assert.strictEqual(db.health, 'healthy');
  assert.strictEqual(db.ports, '5432→5432/tcp');
  assert.strictEqual(db.command, 'docker-entrypoint.s…');
  assert.strictEqual(list.find(c => c.name === 'cache').state, 'running'); // derived from "Up …"
  assert.strictEqual(list.find(c => c.name === 'web').state, 'exited');
  assert.deepStrictEqual(parsePs(''), []);
});

test('ports: IPv6 twins dropped, ranges and unpublished ports kept', () => {
  assert.strictEqual(shortPorts('0.0.0.0:8080->80/tcp, :::8080->80/tcp, 443/tcp'), '8080→80/tcp, 443/tcp');
  assert.strictEqual(shortPorts('127.0.0.1:9000-9001->9000-9001/tcp'), '9000-9001→9000-9001/tcp');
  assert.strictEqual(shortPorts(''), '');
});

test('docker stats: by name, numbers for percentages', () => {
  const s = parseStats('{"Name":"db","CPUPerc":"1.25%","MemPerc":"3.40%","MemUsage":"120MiB / 3.8GiB","NetIO":"1kB / 2kB","BlockIO":"0B / 0B","PIDs":"9"}\n{"Name":"x","CPUPerc":"--","MemPerc":"--"}');
  assert.strictEqual(s.db.cpu, 1.25);
  assert.strictEqual(s.db.mem, 3.4);
  assert.strictEqual(s.db.usage, '120MiB / 3.8GiB');
  assert.strictEqual(s.x.cpu, null);
});

test('docker stats: CPU as a share of the server when the CPU count is known', () => {
  const out = '{"Name":"busy","CPUPerc":"350.00%","MemPerc":"1%"}\n{"Name":"idle","CPUPerc":"0.40%","MemPerc":"1%"}';
  const s = parseStats(out, 8);
  assert.strictEqual(s.busy.cpu, 43.75);
  assert.strictEqual(s.busy.cpuCores, 3.5);
  assert.strictEqual(s.busy.cpus, 8);
  assert.strictEqual(s.idle.cpu, 0.05);
  assert.strictEqual(parseStats('{"Name":"r","CPUPerc":"801%"}', 8).r.cpu, 100); // rounding never passes 100
  assert.strictEqual(parseStats(out, NaN).busy.cpu, 350); // count unknown: docker's own number
});

test('errors: not installed, no permission, daemon down', () => {
  assert.ok(dockerErr('sh: 1: docker: not found').notInstalled);
  assert.ok(dockerErr("'docker' is not recognized as an internal or external command").notInstalled);
  assert.ok(dockerErr('permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock').needsRoot);
  assert.match(dockerErr('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?').text, /not running/);
  assert.strictEqual(dockerErr('boom').text, 'boom');
});

test('terminal commands: names are checked, sudo when the list needed it', () => {
  assert.strictEqual(termCmd('logs', 'db'), 'docker logs -f --tail 200 db');
  assert.strictEqual(termCmd('logs', 'my_app.1', true), 'sudo docker logs -f --tail 200 my_app.1');
  assert.match(termCmd('shell', 'db'), /^docker exec -it db sh -c /);
  assert.throws(() => termCmd('logs', 'db; rm -rf /'));
  assert.throws(() => termCmd('stop', 'db'));
});

test('actions: restart only, names checked', () => {
  assert.strictEqual(actionCmd('restart', 'db'), 'docker restart db');
  assert.throws(() => actionCmd('restart', 'db && reboot'));
  assert.throws(() => actionCmd('rm', 'db'));
});

test('commands: PATH added on Unix only', () => {
  assert.ok(dockerCmd(PS_CMD, false).startsWith('PATH='));
  assert.strictEqual(dockerCmd(PS_CMD, true), PS_CMD);
});
