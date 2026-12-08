const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const A = require("./apps");
const { parseCheck, evaluate, resolve, checkScript } = A;

const amzn = { os: 'linux', osFlavor: 'amzn', osLike: 'centos rhel fedora', osVersion: '2023' };
const ubuntu = { os: 'linux', osFlavor: 'ubuntu', osLike: 'debian', osVersion: '22.04' };
const winSrv = { os: 'windows', osFlavor: 'server', osLike: '', osVersion: '2022' };

test('appliesTo: empty/missing means all; os must match', () => {
  assert.ok(A.appliesTo(undefined, amzn) && A.appliesTo([], winSrv));
  assert.ok(A.appliesTo([{ os: 'linux' }], amzn));
  assert.ok(!A.appliesTo([{ os: 'windows' }], amzn));
});
test('appliesTo: specific flavor vs ~family via osLike', () => {
  assert.ok(A.appliesTo([{ os: 'linux', flavors: ['~rhel'] }], amzn));
  assert.ok(!A.appliesTo([{ os: 'linux', flavors: ['rhel'] }], amzn));
  assert.ok(A.appliesTo([{ os: 'linux', flavors: ['rhel', 'amzn'] }], amzn));
  assert.ok(A.appliesTo([{ os: 'linux', flavors: ['~debian'] }], ubuntu));
  assert.ok(A.appliesTo([{ os: 'linux', flavors: ['~ubuntu'] }], ubuntu)); // family may equal osFlavor
  assert.ok(!A.appliesTo([{ os: 'linux', flavors: ['~rhel'] }], ubuntu));
  assert.ok(A.appliesTo([{ os: 'windows', flavors: ['server'] }], winSrv));
});
test('appliesTo: version prefix and comparisons', () => {
  const v = (version, osVersion) => A.appliesTo([{ os: 'linux', version }], { ...amzn, osVersion });
  assert.ok(v('9', '9.2') && v('9', '9') && !v('9', '19') && !v('9', '10.1'));
  assert.ok(v('22.04', '22.04') && !v('22.04', '22.10'));
  assert.ok(v('>=8', '9.2') && v('>=8', '8') && !v('>=8', '7.9'));
  assert.ok(v('<9', '8.10') && !v('<9', '9.2'));
  assert.ok(v('>=8 <10', '9.2') && !v('>=8 <10', '10') && !v('>=8 <10', '7'));
  assert.ok(v('>=9.2', '9.10') && !v('>=9.10', '9.2')); // numeric, not lexical
  assert.ok(!v('>=8', ''));
});
test('appliesTo: any target matches', () => {
  const when = [{ os: 'windows' }, { os: 'linux', flavors: ['~rhel'], version: '>=8' }];
  assert.ok(A.appliesTo(when, amzn) && A.appliesTo(when, winSrv) && !A.appliesTo(when, ubuntu));
});
test('pick: first match wins', () => {
  const list = [{ when: [{ os: 'linux', flavors: ['amzn'] }], value: 'a' }, { when: [{ os: 'linux' }], value: 'b' }, { value: 'c' }];
  assert.equal(A.pick(list, amzn), 'a');
  assert.equal(A.pick(list, ubuntu), 'b');
  assert.equal(A.pick(list, winSrv), 'c');
  assert.equal(A.pick([{ when: [{ os: 'macos' }], value: 'x' }], amzn), undefined);
});
test('KNOWN_OS lists', () => {
  assert.ok(A.KNOWN_OS.linux.families.some(f => f.key === '~rhel'));
  assert.ok(A.KNOWN_OS.linux.flavors.some(f => f.key === 'amzn'));
  assert.deepEqual(A.KNOWN_OS.windows.flavors.map(f => f.key), ['server', 'client']);
});
test('parseOsFacts', () => {
  assert.deepEqual(A.parseOsFacts('ID="amzn"\nID_LIKE="centos rhel fedora"\nVERSION_ID="2023"\n', 'linux'), { osFlavor: 'amzn', osLike: 'centos rhel fedora', osVersion: '2023' });
  assert.deepEqual(A.parseOsFacts('ID=macos\nVERSION_ID=14.5\n', 'macos'), { osFlavor: 'macos', osLike: '', osVersion: '14.5' });
  assert.deepEqual(A.parseOsFacts('FLAVOR=server\r\nVERSION=2022\r\n', 'windows'), { osFlavor: 'server', osLike: '', osVersion: '2022' });
});

const type = {
  id: 't', port: 8080, http: { url: 'http://localhost:8080/health', expectCode: 200, expectBody: 'ok' },
  path: [{ when: [{ os: 'windows' }], value: 'C:\\MyApp' }, { value: '/opt/myapp' }],
  version: { command: [{ value: '{app}/bin/myapp --version' }], regex: '(\\d+(\\.\\d+)+)' },
  logs: [
    { id: 'l1', name: 'Server log', path: [{ when: [{ os: 'windows' }], value: '{app}\\logs\\s.log' }, { value: '{app}/logs/s.log' }], mode: 'tail', alert: { pattern: 'ERROR', level: 'error' } },
    { id: 'l2', name: 'Win only', path: [{ value: '{app}/w.log' }], when: [{ os: 'windows' }] },
  ],
  processes: [{ id: 'p1', name: 'Worker', cmdMatch: 'myapp-worker', min: 2 }, { id: 'p2', name: 'Deb', cmdMatch: 'x', when: [{ os: 'linux', flavors: ['~debian'] }] }],
};
test('resolve: {app} expansion and OS filtering', () => {
  const c = A.resolve({}, type, amzn);
  assert.equal(c.path, '/opt/myapp');
  assert.equal(c.versionCmd, '/opt/myapp/bin/myapp --version');
  assert.deepEqual(c.logs.map(l => [l.id, l.path]), [['l1', '/opt/myapp/logs/s.log']]);
  assert.deepEqual(c.processes.map(p => p.id), ['p1']);
  const w = A.resolve({}, type, winSrv);
  assert.equal(w.path, 'C:\\MyApp');
  assert.deepEqual(w.logs.map(l => l.path), ['C:\\MyApp\\logs\\s.log', 'C:\\MyApp/w.log']);
  assert.deepEqual(A.resolve({}, type, ubuntu).processes.map(p => p.id), ['p1', 'p2']);
});
test('resolve: overrides merge, lists replace whole', () => {
  const c = A.resolve({ overrides: { port: 9090, path: [{ value: '/srv/x' }], logs: [{ id: 'z', name: 'Z', path: [{ value: '{app}/z.log' }] }] } }, type, amzn);
  assert.equal(c.port, 9090);
  assert.equal(c.path, '/srv/x');
  assert.equal(c.versionCmd, '/srv/x/bin/myapp --version');
  assert.deepEqual(c.logs.map(l => l.path), ['/srv/x/z.log']);
  assert.equal(c.processes.length, 1); // type's processes kept
});

test('parseCheck: POSIX output', () => {
  const cfg = A.resolve({}, type, amzn);
  const out = '@@PORT@@\nopen\n@@HTTP@@\n200\n@@BODY@@\n{"status":"ok","v":"1"}\n@@VERSION@@\nmyapp version 2.4.1 (build 7)\n@@PROC:p1@@\n      3\n@@LOG:l1@@\nSIZE 1234\nERROR boom\nERROR bang\n';
  const r = A.parseCheck(out, cfg);
  assert.deepEqual([r.port, r.httpCode, r.httpOk, r.version, r.processes], [true, 200, true, '2.4.1', { p1: 3 }]);
  assert.deepEqual(r.offsets, { '/opt/myapp/logs/s.log': 1234 });
  assert.deepEqual(r.logHits, [{ logId: 'l1', name: 'Server log', level: 'error', lines: ['ERROR boom', 'ERROR bang'] }]);
});
test('parseCheck: Windows output (CRLF), http failures, body regex', () => {
  const cfg = A.resolve({}, type, winSrv);
  const out = '@@PORT@@\r\nclosed\r\n@@HTTP@@\r\n503\r\n@@BODY@@\r\nnope\r\n@@VERSION@@\r\nv3.0.2\r\n@@PROC:p1@@\r\n0\r\n@@LOG:l1@@\r\nSIZE 10\r\n';
  const r = A.parseCheck(out, cfg);
  assert.deepEqual([r.port, r.httpCode, r.httpOk, r.version, r.logHits], [false, 503, false, '3.0.2', []]);
  assert.equal(A.parseCheck('@@HTTP@@\n200\n@@BODY@@\nbad\n', cfg).httpOk, false); // body regex 'ok' not found
});
test('parseCheck: version from http body when no command; unconfigured checks are null', () => {
  const cfg = { port: null, http: { url: 'u' }, versionCmd: null, versionRegex: '"version":"([^"]+)"', logs: [], processes: [] };
  const r = A.parseCheck('@@HTTP@@\n200\n@@BODY@@\n{"version":"5.1"}\n', cfg);
  assert.deepEqual([r.version, r.port, r.httpOk], ['5.1', null, true]);
});

test('checkScript: POSIX is valid sh and quotes; Windows is PowerShell', () => {
  const cfg = A.resolve({}, { ...type, http: { url: "http://h/it's" } }, amzn);
  const sh = A.checkScript(cfg, { '/opt/myapp/logs/s.log': 5 }, 'linux');
  assert.doesNotThrow(() => execFileSync('sh', ['-n'], { input: sh }));
  assert.match(sh, /@@PORT@@/); assert.match(sh, /@@LOG:l1@@/); assert.match(sh, /@@PROC:p1@@/); assert.match(sh, /o=5;/);
  assert.match(sh, /it'\\''s/);
  const ps = A.checkScript(A.resolve({}, type, winSrv), {}, 'windows');
  assert.match(ps, /Test-NetConnection/); assert.match(ps, /Invoke-WebRequest/); assert.match(ps, /Win32_Process/); assert.match(ps, /\$o = \$s/);
});
test('checkScript: first check starts at the end, rotation resets offset, hits only new lines (runs real sh)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apps-'));
  const f = path.join(dir, "a b's.log");
  fs.writeFileSync(f, 'ERROR old\n');
  const cfg = { port: null, http: null, versionCmd: null, processes: [], logs: [{ id: 'l', name: 'L', path: f, alert: { pattern: 'ERROR' } }] };
  const run = off => A.parseCheck(execFileSync('sh', ['-c', A.checkScript(cfg, off, 'linux')]).toString(), cfg);
  const first = run({});
  assert.deepEqual([first.logHits.length, first.offsets[f]], [0, 10]); // history not alerted
  fs.appendFileSync(f, 'INFO x\nERROR new\n');
  const next = run(first.offsets);
  assert.deepEqual(next.logHits[0].lines, ['ERROR new']);
  assert.equal(run(next.offsets).logHits.length, 0); // nothing new -> no repeat
  fs.writeFileSync(f, 'ERROR fresh\n'); // rotated: smaller than stored offset -> read from 0
  const rot = run(next.offsets);
  assert.deepEqual(rot.logHits[0].lines, ['ERROR fresh']);
  assert.equal(rot.offsets[f], 12);
  fs.rmSync(dir, { recursive: true });
});

test('evaluate: status, first evaluation, transitions only', () => {
  const cfg = A.resolve({}, type, amzn);
  const R = (o = {}) => ({ port: true, httpCode: 200, httpOk: true, version: '1.0', processes: { p1: 2 }, logHits: [], offsets: {}, ...o });
  const first = A.evaluate(null, R(), cfg);
  assert.equal(first.info.status, 'up'); assert.deepEqual(first.events, []);
  assert.equal(A.evaluate(null, R({ port: false }), cfg).events[0].level, 'error'); // first eval but not up
  const same = A.evaluate(first.info, R(), cfg);
  assert.deepEqual(same.events, []); // steady state
  const deg = A.evaluate(first.info, R({ httpCode: 500, httpOk: false }), cfg);
  assert.equal(deg.info.status, 'degraded'); assert.deepEqual(deg.events.map(e => e.level), ['warn']);
  assert.deepEqual(A.evaluate(deg.info, R({ httpCode: 500, httpOk: false }), cfg).events, []); // still degraded
  const rec = A.evaluate(deg.info, R(), cfg);
  assert.equal(rec.events[0].title, 'Recovered');
  const down = A.evaluate(first.info, R({ processes: { p1: 1 } }), cfg); // below min 2
  assert.equal(down.info.status, 'down');
  assert.deepEqual(down.events.map(e => e.title), ['Status: down', 'Process Worker down']);
  const up = A.evaluate(down.info, R(), cfg);
  assert.deepEqual(up.events.map(e => e.title), ['Recovered', 'Process Worker recovered']);
  assert.equal(A.evaluate(first.info, R({ version: '1.1' }), cfg).events[0].body, '1.0 → 1.1');
  const hit = A.evaluate(first.info, R({ logHits: [{ logId: 'l1', name: 'Server log', level: 'error', lines: ['ERROR a'] }] }), cfg);
  assert.equal(hit.events.length, 1); assert.equal(hit.events[0].level, 'error');
});
test('matchLine', () => {
  assert.equal(A.matchLine('x ERROR y', { pattern: 'ERROR|FATAL', level: 'warn' }), 'warn');
  assert.equal(A.matchLine('x ERROR y', { pattern: 'ERROR' }), 'error');
  assert.equal(A.matchLine('fine', { pattern: 'ERROR' }), null);
  assert.equal(A.matchLine('x', null), null);
  assert.equal(A.matchLine('x', { pattern: '(' }), null);
});

test('a log path that is a folder gets the log name as its file', () => {
  const t = { logs: [{ id: 'f', name: 'Console.log', path: [{ value: '/opt/x/Logs/' }] }, { id: 'w', name: 'a.log', path: [{ value: 'c:\\x\\logs\\' }] }, { id: 'p', name: 'Main', path: [{ value: '/var/log/m.log' }] }] };
  assert.deepEqual(A.resolve({}, t, amzn).logs.map(l => l.path), ['/opt/x/Logs/Console.log', 'c:\\x\\logs\\a.log', '/var/log/m.log']);
});

test('services: parse, down status, transition events', () => {
  const cfg = { path: '', port: null, http: null, versionCmd: null, processes: [], logs: [], services: [{ id: 's1', name: 'Web', service: 'nginx' }] };
  const up = parseCheck('@@SVC:s1@@\nrunning\n', cfg), down = parseCheck('@@SVC:s1@@\nfailed\n', cfg);
  assert.equal(up.services.s1, 'running');
  const a = evaluate(undefined, up, cfg);
  assert.equal(a.info.status, 'up');
  assert.deepEqual(a.info.services, { Web: 'running' });
  const b = evaluate(a.info, down, cfg);
  assert.equal(b.info.status, 'down');
  assert.ok(b.events.some(e => e.title === 'Service Web failed'));
  assert.equal(evaluate(b.info, down, cfg).events.length, 0); // no repeat while it stays down
  assert.ok(evaluate(b.info, up, cfg).events.some(e => e.title === 'Service Web running'));
});

test('services: resolve filters by OS and the script asks the right manager', () => {
  const type = { services: [{ id: 'a', service: 'nginx', when: [{ os: 'linux' }] }, { id: 'b', service: 'W3SVC', when: [{ os: 'windows' }] }] };
  const lin = resolve({}, type, { os: 'linux' }), win = resolve({}, type, { os: 'windows' });
  assert.deepEqual(lin.services.map(v => v.id), ['a']);
  assert.match(checkScript(lin, {}, 'linux'), /systemctl is-active -- "\$n"/);
  assert.match(checkScript(win, {}, 'windows'), /Get-Service -Name 'W3SVC'/);
});

test('assign rules: IPs, CIDR, ranges, names, OS; categories AND, entries OR', () => {
  const { ipMatch, ruleMatch, assignedIds } = A;
  assert.ok(ipMatch('10.0.0.5', '10.0.0.5'));
  assert.ok(ipMatch('10.0.0.0/24', '10.0.0.200') && !ipMatch('10.0.0.0/24', '10.0.1.1'));
  assert.ok(ipMatch('10.0.0.10-10.0.0.40', '10.0.0.40') && !ipMatch('10.0.0.10-10.0.0.40', '10.0.0.41'));
  assert.ok(ipMatch('10.0.0.10-40', '10.0.0.25'));
  assert.ok(!ipMatch('10.0.0.0/24', 'web01.local'));
  const web = { id: 'w', name: 'Web-01', host: '10.0.0.7', os: 'linux', osFlavor: 'ubuntu', osLike: 'debian' };
  const db = { id: 'd', name: 'db-01', host: '10.0.1.7', os: 'windows', osFlavor: 'server' };
  assert.ok(!ruleMatch({}, web)); // nothing filled -> nothing matches
  assert.ok(ruleMatch({ names: [{ mode: 'contains', value: 'web' }] }, web));
  assert.ok(!ruleMatch({ names: [{ mode: 'exact', value: 'web' }] }, web));
  assert.ok(ruleMatch({ names: [{ mode: 'exact', value: 'web-01' }] }, web));
  assert.ok(ruleMatch({ when: [{ os: 'linux', flavors: ['~debian'] }], ips: ['10.0.0.0/24'] }, web));
  assert.ok(!ruleMatch({ when: [{ os: 'linux' }], ips: ['10.0.1.0/24'] }, web)); // AND across categories
  const doc = { lists: [], apps: [] }, set = { serverIds: ['x'], rules: { ips: ['10.0.1.0/24'] } };
  assert.deepEqual(assignedIds(doc, set, [web, db, { id: 'r', type: 'rdp', host: '10.0.1.9' }]), ['x', 'd']);
});
