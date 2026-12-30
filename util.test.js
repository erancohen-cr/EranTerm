const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { shq, plainText, logLevel, parseLogTime, logRowVisible, fileKind, buildRdp, remoteDir, buildAiRequest, parseAiResponse,
  normModel, validModel, buildModelsRequest, parseModels, hostKeyDecision, screenCmd, wordSteps, arrange, moveId, menuOrder, copyName, decodeText } = require('./util');

test('file manager: paste names and text detection', () => {
  assert.strictEqual(copyName('a.txt', 1), 'a copy.txt');
  assert.strictEqual(copyName('a.txt', 2), 'a copy 2.txt');
  assert.strictEqual(copyName('.env', 1), '.env copy');
  assert.strictEqual(decodeText(Buffer.from('héllo')), 'héllo');
  assert.strictEqual(decodeText(Buffer.from('\ufeffhi', 'utf16le')), 'hi');
  assert.strictEqual(decodeText(Buffer.from([1, 0, 2])), null);
});

test('manual server order: arranged groups only, new servers last', () => {
  const s = (id, g) => ({ id, g }), orders = { x: ['c', 'a', 'gone'] };
  const run = list => arrange(list, i => i.g, i => orders[i.g]).map(i => i.id).join('');
  assert.strictEqual(run([s('a', 'x'), s('1', 'y'), s('b', 'x'), s('c', 'x'), s('0', 'y')]), 'c1ab0');
  assert.strictEqual(run([s('b', 'y'), s('a', 'y')]), 'ba');
  assert.deepStrictEqual(moveId(['a', 'b', 'c'], 'a', 'c', true), ['b', 'c', 'a']);
  assert.deepStrictEqual(moveId(['a', 'b', 'c'], 'c', 'a', false), ['c', 'a', 'b']);
  assert.deepStrictEqual(moveId(['a', 'b'], 'new', 'b', false), ['a', 'new', 'b']);
  assert.deepStrictEqual(moveId(['a', 'b'], 'a', 'a', true), ['a', 'b']);
});

test('Option+arrows: columns to the previous word start / next word end', () => {
  const cells = t => [...t];
  const line = cells('$ ls /var/log/nginx  ');
  assert.strictEqual(wordSteps(line, 19, -1), 5);   // after nginx -> start of nginx
  assert.strictEqual(wordSteps(line, 14, -1), 4);   // start of nginx -> start of log
  assert.strictEqual(wordSteps(line, 2, 1), 2);     // before ls -> after ls
  assert.strictEqual(wordSteps(line, 4, 1), 5);     // after ls -> after var (space, /, v, a, r)
  assert.strictEqual(wordSteps(line, 19, 1), 0);    // at the end of the text: nowhere to go
  assert.strictEqual(wordSteps(line, 21, -1), 7);   // after two typed spaces: crosses them too
  assert.strictEqual(wordSteps(line, 0, -1), 0);
  assert.strictEqual(wordSteps(['a', ' ', '日', '', '本', ''], 6, -1), 2); // wide characters: one keypress each
});

test('screen commands: typed, recalled from the prompt line, and look-alikes', () => {
  for (const c of ['screen', 'screen -S eitan-screen', ' screen -dr x', 'sudo screen -r', 'sudo -u bob screen', '/usr/bin/screen -x'])
    assert.ok(screenCmd(c), c);
  for (const c of ['man screen', 'screenfetch', 'echo screen', 'tmux', '']) assert.ok(!screenCmd(c), c);
  assert.ok(screenCmd('[eitan@web1 ~]$ screen -S eitan-screen', true));
  assert.ok(screenCmd('root@db:/var/log# sudo screen -r', true));
  assert.ok(!screenCmd('[eitan@web1 ~]$ man screen', true));
  assert.ok(!screenCmd('screen -r', true)); // no prompt on the row: not a command line we can read
});

test('host keys: first use, same key, moved entry, changed key, legacy record', () => {
  assert.deepStrictEqual(hostKeyDecision(undefined, 'h:22', 'A'), { store: { addr: 'h:22', fp: 'A' }, replaced: false, moved: false, first: true });
  assert.strictEqual(hostKeyDecision({ addr: 'h:22', fp: 'A' }, 'h:22', 'A').replaced, false);
  const moved = hostKeyDecision({ addr: 'old:22', fp: 'A' }, 'new:22', 'B');
  assert.ok(moved.replaced && moved.moved && moved.oldFp === 'A');
  const changed = hostKeyDecision({ addr: 'h:22', fp: 'A' }, 'h:22', 'B');
  assert.ok(changed.replaced && !changed.moved);
  assert.deepStrictEqual(changed.store, { addr: 'h:22', fp: 'B' });
  const legacy = hostKeyDecision('A', 'h:22', 'B'); // old builds stored only the fingerprint
  assert.ok(legacy.replaced && !legacy.moved);
  assert.strictEqual(hostKeyDecision('A', 'h:22', 'A').replaced, false);
});

test('model names: pasted forms are normalized, unsafe ones rejected', () => {
  assert.strictEqual(normModel(' models/gemini-3.1-pro-preview '), 'gemini-3.1-pro-preview'); // as in Gemini's error text
  assert.strictEqual(normModel('"gpt-5"'), 'gpt-5');
  assert.ok(validModel(normModel('models/gemini-3.1-pro-preview')));
  assert.ok(!validModel(normModel('models/../../x')));
  assert.ok(!validModel('gpt 5'));
});

test('model lists per provider', () => {
  assert.match(buildModelsRequest('gemini', 'K').url, /v1beta\/models/);
  assert.strictEqual(buildModelsRequest('openai', 'K').headers.authorization, 'Bearer K');
  assert.deepStrictEqual(parseModels('gemini', { models: [
    { name: 'models/gemini-3.1-pro-preview', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
  ] }), ['gemini-3.1-pro-preview']);
  assert.deepStrictEqual(parseModels('openai', { data: [{ id: 'gpt-5' }, { id: 'whisper-1' }, { id: 'gpt-4o-realtime' }, { id: 'o3' }] }), ['o3', 'gpt-5']);
  assert.deepStrictEqual(parseModels('anthropic', { data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }] }), ['claude-sonnet-5-5', 'claude-opus-5-5']);
});

test('AI providers: request shape and response parsing', () => {
  const a = { key: 'K', model: 'm-1', system: 'SYS', content: 'Q', maxTokens: 1000 };
  const c = buildAiRequest('anthropic', a);
  assert.strictEqual(c.headers['x-api-key'], 'K');
  assert.strictEqual(c.body.system, 'SYS');
  const o = buildAiRequest('openai', a);
  assert.strictEqual(o.headers.authorization, 'Bearer K');
  assert.deepStrictEqual(o.body.messages.map(m => m.role), ['system', 'user']);
  assert.strictEqual(o.body.max_completion_tokens, 4096);
  const g = buildAiRequest('gemini', { ...a, model: 'gemini-2.5-flash' });
  assert.match(g.url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.strictEqual(g.headers['x-goog-api-key'], 'K');
  assert.strictEqual(g.body.systemInstruction.parts[0].text, 'SYS');
  assert.throws(() => buildAiRequest('gemini', { ...a, model: '../x?key=1' }), /Invalid model/); // no URL injection
  assert.throws(() => buildAiRequest('nope', a), /Unknown/);
  assert.strictEqual(parseAiResponse('anthropic', { content: [{ type: 'text', text: 'hi' }] }), 'hi');
  assert.strictEqual(parseAiResponse('openai', { choices: [{ message: { content: 'hi' } }] }), 'hi');
  assert.strictEqual(parseAiResponse('gemini', { candidates: [{ content: { parts: [{ text: 'h' }, { text: 'i' }] } }] }), 'hi');
  assert.strictEqual(parseAiResponse('openai', {}), '');
});

test('shq survives quotes, spaces and $', () => {
  const nasty = `it's a "file" $(rm -rf /) ; x`;
  assert.strictEqual(execFileSync('sh', ['-c', `printf %s ${shq(nasty)}`]).toString(), nasty);
});

test('logLevel', () => {
  assert.strictEqual(logLevel('3165 ERROR 10755 MinionHost.cpp:786 end'), 'error');
  assert.strictEqual(logLevel('3170 WARNING 10755 disconnected'), 'warn');
  assert.strictEqual(logLevel('[warn] disk'), 'warn');
  assert.strictEqual(logLevel('3166 INFO 10755 Got RPC request'), 'info');
  assert.strictEqual(logLevel('plain line'), '');
  assert.strictEqual(logLevel('INFORMATION'), ''); // word boundary
});

test('parseLogTime', () => {
  const iso = Date.parse('2026-11-15T11:32:28Z');
  assert.strictEqual(parseLogTime('2026-11-15T13:32:28+0200 host systemd[1]: x'), iso); // journalctl short-iso
  assert.strictEqual(parseLogTime('2026-11-15 11:32:28,123Z INFO x'), iso);
  assert.strictEqual(parseLogTime('1.2.3.4 - - [15/Nov/2026:13:32:28 +0200] "GET /"'), iso);
  assert.strictEqual(parseLogTime('2026-11-15 13:32:28 INFO x'), new Date(2026, 10, 15, 13, 32, 28).getTime()); // local
  const now = new Date(2027, 0, 2).getTime();
  assert.strictEqual(parseLogTime('Dec 31 23:59:00 host cron: x', now), new Date(2026, 11, 31, 23, 59).getTime()); // year rollover
  assert.strictEqual(parseLogTime('Jan  1 10:00:00 host x', now), new Date(2027, 0, 1, 10).getTime());
  assert.strictEqual(parseLogTime('plain line'), null);
  assert.strictEqual(parseLogTime('x'.repeat(70) + ' 2026-11-15T13:32:28Z'), null); // only near the start
});

test('logRowVisible', () => {
  const row = { t: 1000, lv: 'error', text: 'disk full' };
  assert.ok(logRowVisible(row, {}));
  assert.ok(!logRowVisible(row, { cutoff: 2000 }));                       // too old
  assert.ok(logRowVisible({ ...row, t: null }, { cutoff: 2000 }));        // no timestamp: always shown
  assert.ok(logRowVisible(row, { levels: new Set(['error', 'warn']) }));
  assert.ok(!logRowVisible(row, { levels: new Set(['info']) }));
  assert.ok(!logRowVisible({ ...row, lv: '' }, { levels: new Set(['info']) })); // unleveled hidden when filtering levels
  assert.ok(logRowVisible(row, { term: 'nope' }));                        // highlight mode never hides
  assert.ok(!logRowVisible(row, { term: 'nope', onlyMatches: true }));
  assert.ok(logRowVisible(row, { term: 'disk', onlyMatches: true }));
});

test('fileKind', () => {
  const k = (name, extra = {}) => fileKind({ name, type: 'file', mode: 0o100644, ...extra });
  assert.strictEqual(k('etc', { type: 'dir', mode: 0o40755 }), 'dir');
  assert.strictEqual(k('deploy.sh'), 'exec');                       // script by extension, even without +x
  assert.strictEqual(k('node', { mode: 0o100755 }), 'exec');        // +x binary
  assert.strictEqual(k('notes.yaml', { mode: 0o100755 }), 'exec');  // +x wins over extension
  assert.strictEqual(k('app.log'), 'text');
  assert.strictEqual(k('.bashrc'), 'text');
  assert.strictEqual(k('Dockerfile'), 'text');
  assert.strictEqual(k('backup.tar.gz'), 'archive');
  assert.strictEqual(k('logo.png'), 'image');
  assert.strictEqual(k('libc.so.6', { link: 'libc-2.31.so' }), 'link');
  assert.strictEqual(k('data.bin2'), 'file');
  assert.strictEqual(k('noperm', { mode: undefined }), 'file');      // mode missing: no crash
});

test('buildRdp', () => {
  const f = buildRdp({ host: 'win01', port: 3390, username: 'admin', domain: 'CORP' });
  assert.match(f, /^full address:s:win01:3390\r\n/);
  assert.match(f, /\r\nusername:s:CORP\\admin\r\n/);
  assert.match(buildRdp({ host: 'h' }), /full address:s:h:3389/);
  assert.doesNotMatch(buildRdp({ host: 'h' }), /username/);
  // newline injection can't add a setting line
  const evil = buildRdp({ host: 'h', username: 'x\r\ndrivestoredirect:s:*' });
  assert.doesNotMatch(evil, /^drivestoredirect/m);
});

test('remoteDir', () => {
  const sh = expr => execFileSync('sh', ['-c', `printf %s ${expr}`], { env: { HOME: '/home/me' } }).toString();
  assert.strictEqual(sh(remoteDir('~')), '/home/me');
  assert.strictEqual(sh(remoteDir('~/my app')), '/home/me/my app');
  assert.strictEqual(sh(remoteDir('/opt/$(x)')), '/opt/$(x)');
  assert.strictEqual(sh(remoteDir('')), '/home/me');
});

test('parseCliModels reads cursor-agent model lists', () => {
  const { parseCliModels } = require('./util');
  const out = '\x1b[1mAvailable models\x1b[0m\n\n  * auto (current)\n  - gpt-5   GPT-5\n  sonnet-4.5 - Claude\n\nTip: use --model <id>\n';
  assert.deepStrictEqual(parseCliModels(out), ['auto', 'gpt-5', 'sonnet-4.5']);
});

test('script variables: parse, local over global, unknown and go templates left alone, run keys', () => {
  const { parseVars, varsText, fillVars, scriptKeys } = require('./util');
  const v = parseVars('# c\nhost = web1\n\nport=80 \nbad line\n');
  assert.deepStrictEqual(v, { host: 'web1', port: '80' });
  assert.strictEqual(varsText(v), 'host=web1\nport=80');
  const r = fillVars('curl {{host}}:{{ port }}/{{path}} {{.Names}} {{json .X}}', { port: '8080' }, { host: 'g', port: '1' });
  assert.strictEqual(r.text, 'curl g:8080/{{path}} {{.Names}} {{json .X}}');
  assert.deepStrictEqual(r.missing, ['path']);
  assert.strictEqual(scriptKeys('df -h'), 'df -h\r');
  assert.strictEqual(scriptKeys('df -h', { confirm: true }), 'df -h');
  assert.strictEqual(scriptKeys('a\nb', { root: true }), "sudo sh -s <<'ERATERM_SCRIPT'\ra\rb\rERATERM_SCRIPT\r");
  // PowerShell: one line, the script round-trips as UTF-16LE base64, root ignored
  const ps = scriptKeys('Get-Date\né', { powershell: true, root: true });
  const m = ps.match(/^powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ([A-Za-z0-9+/=]+)\r$/);
  assert.ok(m);
  assert.strictEqual(Buffer.from(m[1], 'base64').toString('utf16le'), 'Get-Date\né');
});

test('script variables: environment layer and {{envkey.name}}', () => {
  const { fillVars } = require('./util');
  const r = fillVars('{{a}} {{b}} {{c}} {{prod.db}} {{dev.db}} {{x.y}}', { a: 'L' }, { a: 'G', b: 'G', c: 'G' }, { a: 'E', b: 'E' },
    { prod: { db: 'p1' }, dev: {} });
  assert.strictEqual(r.text, 'L E G p1 {{dev.db}} {{x.y}}');
  assert.deepStrictEqual(r.missing, ['dev.db', 'x.y']);
});

test('plainText: strips escapes, applies backspace and carriage return', () => {
  assert.strictEqual(plainText('\x1b]0;title\x07\x1b[1;32mok\x1b[0m\r\nab\x08c\r\n10%\r50%\rdone\n'), 'ok\nac\ndone\n');
});

test('nested groups: tree order, paths, and no loops', () => {
  const { cleanParents, groupPath, groupsUnder, groupTree } = require('./util');
  const p = cleanParents({ eu: 'prod', db: 'eu', us: 'prod', lost: 'gone', prod: 'db', me: 'me' }, (g, up) => up !== 'gone'); // prod -> db would close a loop
  assert.deepStrictEqual(p, { eu: 'prod', db: 'eu', us: 'prod' });
  assert.deepStrictEqual(groupPath('db', p), ['prod', 'eu']);
  assert.deepStrictEqual(groupsUnder('prod', p), ['prod', 'eu', 'db', 'us']);
  assert.deepStrictEqual(groupTree(['us', 'lab', 'db'], p), ['lab', 'prod', 'eu', 'db', 'us']); // prod and eu added: db is inside them
});

test('localhost history is kept by number of commands or by days; old plain entries are converted', () => {
  const { pruneHist, histPolicy } = require('./util');
  const now = 1e12, day = 864e5, list = [{ c: 'a', t: now }, { c: 'b', t: now - 2 * day }, { c: 'c', t: now - 9 * day }];
  assert.deepStrictEqual(pruneHist(list, { by: 'count', count: 2 }, now).map(x => x.c), ['a', 'b']);
  assert.deepStrictEqual(pruneHist(list, { by: 'days', days: 7, count: 1 }, now).map(x => x.c), ['a', 'b']);
  assert.deepStrictEqual(pruneHist(['ls'], { by: 'days', days: 1 }, now), [{ c: 'ls', t: now }]);
  const pinned = [list[0], { ...list[2], p: true }];
  assert.deepStrictEqual(pruneHist(pinned, { by: 'days', days: 1 }, now).map(x => x.c), ['a', 'c']);
  assert.deepStrictEqual(pruneHist([...list, pinned[1]], { by: 'count', count: 1 }, now).map(x => x.c), ['a', 'c']);
  assert.deepStrictEqual(histPolicy(null), { by: 'count', count: 500, days: 30 });
  assert.strictEqual(histPolicy({ count: 1e9 }).count, 10000);
});

test('right-click menus: same section order everywhere, separators only between sections', () => {
  const ids = items => menuOrder(items.map(i => (i === '-' ? { sep: true } : { id: i }))).map(i => i.id || '-').join(' ');
  assert.strictEqual(ids(['delete', '-', 'star', 'edit', 'mute', 'connect', '-']), 'connect - star mute - edit - delete');
  assert.strictEqual(ids(['csv', 'snap', 'start', 'fav']), 'fav - start - snap - csv');
  assert.strictEqual(ids(['tg:b', 'tgNew', 'tg:a']), 'tgNew tg:b tg:a'); // dynamic ids keep their given order
  assert.strictEqual(ids(['csv', 'deleteAll', 'host', 'revertLast', 'snap']), 'host - snap revertLast deleteAll - csv');
});

test('History table: numbering, column filters, sorting, safe CSV', () => {
  const { histRows, histView, histCsv } = require('./util');
  const rows = histRows([{ c: 'ls', t: 2000 }, { c: '=1+1', sh: 'bash', ln: 7 }, { c: 'pwd', t: 1000, p: true }]);
  assert.deepStrictEqual(rows.map(r => r.num), [3, 2, 1]);
  const nums = (f, s) => histView(rows, f, s).map(r => r.num);
  assert.deepStrictEqual(nums({}, null), [1, 3, 2]); // pinned first
  assert.deepStrictEqual(nums({ c: 'L' }, null), [3]);
  assert.deepStrictEqual(nums({ sh: 'bash', ln: '7' }, null), [2]);
  assert.deepStrictEqual(nums({}, { k: 'date', dir: 1 }), [1, 3, 2]); // undated last
  assert.deepStrictEqual(nums({}, { k: 'date', dir: -1 }), [3, 1, 2]);
  assert.deepStrictEqual(nums({}, { k: 'num', dir: 1 }), [1, 2, 3]);
  assert.strictEqual(histCsv([rows[1]], [{ k: 'num', label: '#' }, { k: 'c', label: 'Command' }]), '"#","Command"\r\n"2","\'=1+1"');
});

test('Action Log entity type', () => {
  const { entityType } = require('./util');
  const of = action => entityType({ action });
  assert.deepStrictEqual(['env.create', 'file.mkdir', 'connect', 'vcenter.add', 'vcenter.delete', 'vcenter.start', 'vcenter.createFolder', 'team.script.publish', 'team.create', 'nope'].map(of),
    ['Environment', 'Folder', 'Server', 'vCenter', 'vCenter', 'VM', 'Folder', 'Script', 'Team', '']);
  assert.strictEqual(entityType({ action: 'vcenter.move', type: 'Folder' }), 'Folder');
});

test('mergeVcHist: a task seen again replaces itself, newest first, kept by count or days', () => {
  const { mergeVcHist } = require('./util');
  const day = 864e5, now = 10 * day;
  const old = [{ k: 'a', t: now - 5 * day, status: 'x' }, { k: 'b', t: now - day, status: 'In progress' }];
  const rows = [{ k: 'b', t: now - day, status: 'Completed' }, { k: 'c', t: now }];
  assert.deepStrictEqual(mergeVcHist(old, rows, { by: 'count', count: 2 }, now).map(r => [r.k, r.status]), [['c', undefined], ['b', 'Completed']]);
  assert.deepStrictEqual(mergeVcHist(old, rows, { by: 'days', days: 3 }, now).map(r => r.k), ['c', 'b']);
});

test('upload permissions: commands and Action Log note', () => {
  const { untarCmd, chmodCmd, dirMode, permMode, permsNote } = require('./util');
  assert.equal(untarCmd('/opt/app', null), "mkdir -p '/opt/app' && tar xzf - -C '/opt/app'");
  assert.equal(untarCmd('~/x', { keep: true }), `mkdir -p "$HOME"/'x' && tar xzpf - -C "$HOME"/'x'`);
  assert.equal(untarCmd('/opt', { mode: '640' }), "mkdir -p '/opt' && tar xzf - -C '/opt'");
  assert.equal(chmodCmd("/it's", 0o640), "cd '/it'\\''s' && xargs -0 chmod 640");
  assert.equal(chmodCmd('/opt', 0o044), "cd '/opt' && xargs -0 chmod 044");
  assert.equal(dirMode(0o644).toString(8), '755');
  assert.equal(dirMode(0o600).toString(8), '700');
  assert.equal(permMode({ mode: '9; rm' }), null); // only 3 octal digits reach chmod
  assert.equal(permMode({ mode: '7777' }), null);
  assert.equal(permsNote({ keep: true }), ' (permissions kept)');
  assert.equal(permsNote({ mode: '755' }), ' (permissions 755)');
  assert.equal(permsNote(null), '');
});

test('upload permissions: a Windows computer has none to keep', () => {
  const { usablePerms } = require('./util');
  assert.equal(usablePerms({ keep: true }, 'win32'), null);
  assert.deepEqual(usablePerms({ mode: '640' }, 'win32'), { mode: '640' });
  assert.deepEqual(usablePerms({ keep: true }, 'darwin'), { keep: true });
  assert.equal(usablePerms(null, 'win32'), null);
});

test('upload permissions: a folder upload changes only what it uploaded', { skip: process.platform === 'win32' }, () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const { untarCmd, uploadEntries, chmodCmd, dirMode } = require('./util');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eranterm-perms-'));
  try {
    const src = path.join(tmp, 'local', 'my app'), srv = path.join(tmp, "srv it's"), mode = f => fs.statSync(path.join(srv, 'my app', f)).mode & 0o777;
    fs.mkdirSync(path.join(src, 'sub', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(srv, 'my app'), { recursive: true });
    for (const f of ['a.txt', 'sub/new\nline.txt', 'sub/deep/$(x).txt']) fs.writeFileSync(path.join(src, f), 'x', { mode: 0o600 });
    fs.writeFileSync(path.join(srv, 'my app', 'run.sh'), 'x'); fs.chmodSync(path.join(srv, 'my app', 'run.sh'), 0o755); // already on the server
    fs.symlinkSync('run.sh', path.join(src, 'link')); // chmod through it would hit run.sh
    const { files, dirs } = uploadEntries(src);
    assert.deepEqual([...files].sort(), ['./my app/a.txt', './my app/sub/deep/$(x).txt', './my app/sub/new\nline.txt']);
    assert.deepEqual(dirs, ['./my app/sub/deep', './my app/sub', './my app']);
    const sh = (cmd, input) => execFileSync('sh', ['-c', cmd], { input });
    sh(untarCmd(srv, { mode: '640' }), execFileSync('tar', ['czf', '-', '-C', path.dirname(src), 'my app']));
    sh(chmodCmd(srv, 0o640), files.join('\0') + '\0');
    sh(chmodCmd(srv, dirMode(0o640)), dirs.join('\0') + '\0');
    for (const f of ['a.txt', 'sub/new\nline.txt', 'sub/deep/$(x).txt']) assert.equal(mode(f), 0o640);
    for (const d of ['.', 'sub', 'sub/deep']) assert.equal(mode(d), 0o750);
    assert.equal(mode('run.sh'), 0o755);
    assert.deepEqual(uploadEntries(path.join(src, 'link')), { files: [], dirs: [] });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('script OS tags', () => {
  const { osScriptTags } = require('./util');
  assert.strictEqual(osScriptTags([]), null);
  assert.strictEqual(osScriptTags([{ os: 'linux' }, { os: '' }]), null);
  const u = osScriptTags([{ os: 'linux', osFlavor: 'ubuntu', osLike: 'debian' }]);
  assert.ok(u.has('linux') && u.has('ubuntu') && u.has('debian') && !u.has('rhel') && !u.has('windows'));
  assert.ok(osScriptTags([{ os: 'linux' }]).has('ubuntu'));
  assert.ok(osScriptTags([{ os: 'windows' }]).has('windows'));
});

test('terminal line times', () => {
  const { LineTimes, lineTimeText } = require('./util');
  const lt = new LineTimes();
  lt.add(0, 1000); lt.add(5, 1500); lt.add(9, 4000);
  assert.deepStrictEqual([0, 5, 6, 9, 10].map(y => lt.at(y)), [1000, 1000, 4000, 4000, null]);
  lt.drop(6); // the oldest 6 lines left the scrollback
  assert.deepStrictEqual([lt.marks.length, lt.at(0), lt.at(3), lt.at(4)], [1, 4000, 4000, null]);
  lt.add(1, 9000); // screen cleared: the cursor is higher than before
  assert.deepStrictEqual([lt.at(0), lt.at(1), lt.at(2)], [9000, 9000, null]);

  const log = new LineTimes(); // each line ends with a newline: the cursor waits on an empty row
  log.add(1, 1000, true); log.add(2, 5000, true); log.add(2, 9000, true); // the last one wrote nothing
  assert.deepStrictEqual([log.at(0), log.at(1), log.at(2)], [1000, 5000, null]);

  // lines A (rows 0-1), B (2), C (3-4), cursor on D (5); wider: A 0, B 1, C 2, D 3
  const w = new LineTimes();
  w.add(1, 1000); w.add(2, 2000); w.add(4, 3000); w.add(5, 4000);
  const packed = w.pack(y => y === 1 || y === 4, 5);
  w.unpack(packed, () => false, 3);
  assert.deepStrictEqual([0, 1, 2, 3].map(y => w.at(y)), [1000, 2000, 3000, 4000]);
  w.unpack(w.pack(() => false, 3), y => y === 1 || y === 4, 5); // and back
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(y => w.at(y)), [1000, 1000, 2000, 3000, 3000, 4000]);

  const noon = new Date(2026, 11, 29, 12, 0, 5).getTime();
  assert.strictEqual(lineTimeText(noon, noon + 60000), '12:00:05');
  assert.strictEqual(lineTimeText(noon, noon + 86400000), '2026-12-29 12:00:05');
});
