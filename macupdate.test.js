const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { bundlePath, stage, swap, adapter } = require('./macupdate');
const { EventEmitter } = require('events');
const { CancellationToken } = require('builder-util-runtime');

test('bundlePath refuses places that cannot be replaced', () => {
  assert.strictEqual(bundlePath('/Volumes/EranTerm/EranTerm.app/Contents/MacOS/EranTerm'), null);
  assert.strictEqual(bundlePath('/private/var/x/AppTranslocation/1/d/EranTerm.app/Contents/MacOS/EranTerm'), null);
});

test('stage checks the sha512 and swap replaces the app', { skip: process.platform !== 'darwin' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const make = (dir, v) => { const a = path.join(root, dir, 'EranTerm.app'); fs.mkdirSync(a, { recursive: true }); fs.writeFileSync(path.join(a, 'v'), v); return a; };
  const app = make('installed', 'old');
  const zip = path.join(root, 'new.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', make('build', 'new'), zip]);
  const body = fs.readFileSync(zip);
  const server = http.createServer((_q, res) => res.end(body));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/new.zip`;

  await assert.rejects(stage(url, 'wrong', app), /checksum/);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(app)), ['EranTerm.app']); // nothing left behind
  swap(await stage(url, crypto.createHash('sha512').update(body).digest('base64'), app), false);
  assert.strictEqual(fs.readFileSync(path.join(app, 'v'), 'utf8'), 'new');
});

test('adapter: progress, then installs on quit unless turned off', { skip: process.platform !== 'darwin' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const make = (dir, v) => { const a = path.join(root, dir, 'EranTerm.app'); fs.mkdirSync(a, { recursive: true }); fs.writeFileSync(path.join(a, 'v'), v); return a; };
  const bundle = make('installed', 'old');
  const zip = path.join(root, 'new.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', make('build', 'new'), zip]);
  const body = fs.readFileSync(zip);
  const server = http.createServer((_q, res) => res.writeHead(200, { 'content-length': body.length }).end(body));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const sha512 = crypto.createHash('sha512').update(body).digest('base64');
  const feed = Object.assign(new EventEmitter(), { checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: '9.0.0', files: [{ url: 'x-arm64-mac.zip', sha512 }] } }) });
  const app = new EventEmitter();
  const left = () => fs.mkdirSync(path.join(path.dirname(bundle), '.eranterm-update-old'));
  left(); // from a run that was killed
  const u = adapter({ feed, app, bundle, base: `http://127.0.0.1:${server.address().port}` });
  const seen = [];
  u.on('download-progress', p => seen.push(p.percent)).on('update-downloaded', i => seen.push(i.version));
  assert.deepStrictEqual(fs.readdirSync(path.dirname(bundle)), ['EranTerm.app']);
  await u.checkForUpdates();

  const cancelled = new CancellationToken();
  const stopped = u.downloadUpdate(cancelled);
  cancelled.cancel();
  await assert.rejects(stopped);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(bundle)), ['EranTerm.app']); // nothing left behind

  await u.downloadUpdate(new CancellationToken());
  assert.deepStrictEqual(seen.slice(-2), [100, '9.0.0']);
  u.autoInstallOnAppQuit = false;
  left(); // a download cut off by this quit
  app.emit('will-quit');
  assert.strictEqual(fs.readFileSync(path.join(bundle, 'v'), 'utf8'), 'old');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(bundle)), ['EranTerm.app']);
});
