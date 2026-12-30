const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createUpdater } = require('./updater');

class Token { cancelled = false; cancel() { this.cancelled = true; } }
const tick = () => new Promise(r => setImmediate(r));
function setup(mac = false, canDownload = true) {
  const updater = new EventEmitter(), logs = [];
  let finish;
  Object.assign(updater, {
    checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } }),
    downloadUpdate: () => new Promise((ok, no) => { finish = { ok, no }; }),
    quitAndInstall: () => logs.push('quit'),
  });
  const u = createUpdater({ updater, Token, auto: !mac, canDownload, packaged: true, log: m => logs.push(m), changed: () => {} });
  return { updater, u, logs, finish: () => finish };
}

test('download: progress, then ready; install on quit can be turned off', async () => {
  const { updater, u, logs } = setup();
  await u.check(); await tick();
  updater.emit('download-progress', { percent: 53.4, transferred: 1, total: 2, bytesPerSecond: 3 });
  assert.deepStrictEqual([u.state().phase, u.state().percent], ['downloading', 53]);
  assert.ok(logs.includes('downloading v2.0.0: 53%'));
  updater.emit('update-downloaded', { version: '2.0.0' });
  u.cancel();
  assert.strictEqual(u.state().phase, 'deferred');
  assert.strictEqual(updater.autoInstallOnAppQuit, false);
  await u.check(); // the same version again keeps the choice
  assert.strictEqual(u.state().phase, 'deferred');
  u.install();
  assert.ok(logs.includes('quit'));
});

test('cancel sticks: late events ignored, not restarted until asked', async () => {
  const { updater, u, finish } = setup();
  await u.check(); await tick();
  u.cancel();
  updater.emit('download-progress', { percent: 90 });
  updater.emit('update-downloaded', { version: '2.0.0' });
  assert.strictEqual(u.state().phase, 'cancelled');
  assert.strictEqual(updater.autoInstallOnAppQuit, false);
  finish().no(new Error('cancelled')); await tick();
  await u.check();
  assert.strictEqual(u.state().phase, 'cancelled');
  await u.check(true); await tick();
  assert.strictEqual(u.state().phase, 'downloading');
});

test('failures show as error; macOS waits to be asked', async () => {
  const win = setup();
  await win.u.check(); await tick();
  win.finish().no(new Error('net down\nstack')); await tick();
  assert.deepStrictEqual([win.u.state().phase, win.u.state().error], ['error', 'net down']);
  const mac = setup(true);
  await mac.u.check();
  assert.deepStrictEqual(mac.u.state(), { phase: 'available', version: '2.0.0', inApp: true });
  mac.u.download(); await tick();
  assert.strictEqual(mac.u.state().phase, 'downloading');
  const stuck = setup(true, false);
  await stuck.u.check(); stuck.u.download();
  assert.deepStrictEqual(stuck.u.state(), { phase: 'available', version: '2.0.0', inApp: false });
});
