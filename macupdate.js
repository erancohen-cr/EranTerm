// macOS self-update for unsigned builds (electron-updater can only install signed ones): download the release zip
// ourselves (no quarantine attribute, so Gatekeeper stays out of the way), check its sha512, swap the bundle on quit.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync, spawn } = require('child_process');
const { EventEmitter } = require('events');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');

const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, err => (err ? rej(err) : res())));

// The .app we are running from, or null when it can't be replaced (translocated, on a mounted DMG, no permission).
function bundlePath(execPath) {
  const app = path.resolve(execPath, '../../..');
  if (!app.endsWith('.app') || app.includes('/AppTranslocation/') || app.startsWith('/Volumes/')) return null;
  try { fs.accessSync(path.dirname(app), fs.constants.W_OK); fs.accessSync(app, fs.constants.W_OK); } catch { return null; }
  return app;
}

// Download and unpack next to the app (same volume, so the swap is a rename). Returns what swap() needs.
async function stage(url, sha512, app, { signal, onProgress } = {}) {
  const dir = fs.mkdtempSync(path.join(path.dirname(app), '.eranterm-update-'));
  try {
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error(`Download failed (HTTP ${r.status})`);
    const zip = path.join(dir, 'update.zip');
    const hash = crypto.createHash('sha512');
    const total = Number(r.headers.get('content-length')) || 0, began = Date.now();
    let got = 0, shown = -1;
    await pipeline(Readable.fromWeb(r.body), async function* (src) {
      for await (const c of src) {
        hash.update(c); got += c.length;
        const percent = total ? Math.floor(got / total * 100) : 0;
        if (percent !== shown) { shown = percent; onProgress?.({ percent, transferred: got, total, bytesPerSecond: got / Math.max(Date.now() - began, 1) * 1000 }); }
        yield c;
      }
    }, fs.createWriteStream(zip), { signal });
    if (hash.digest('base64') !== sha512) throw new Error('The download is damaged (checksum mismatch).');
    await run('/usr/bin/ditto', ['-x', '-k', zip, dir]);
    const next = path.join(dir, 'EranTerm.app');
    if (!fs.existsSync(next)) throw new Error('The download has no EranTerm.app.');
    return { app, dir, next };
  } catch (e) {
    await run('/bin/rm', ['-rf', dir]); // not fs.rm: inside Electron it trips over app.asar
    throw e;
  }
}

// Synchronous, for will-quit. The old bundle moves into the staging folder; a shell removes it after we exit.
function swap({ app, dir, next }, relaunch) {
  const old = path.join(dir, 'old.app');
  fs.renameSync(app, old);
  try { fs.renameSync(next, app); } catch (e) { fs.renameSync(old, app); throw e; }
  spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; rm -rf "$2"; [ -z "$4" ] || open "$3"',
    'sh', String(process.pid), dir, app, relaunch ? '1' : ''], { detached: true, stdio: 'ignore' }).unref();
}

// The same events and methods updater.js uses on electron-updater: versions come from its feed, the download
// and install are ours.
function adapter({ feed, app, bundle, base }) {
  const u = new EventEmitter().on('error', () => {});
  let info = null, staged = null, relaunch = false;
  const drop = s => execFileSync('/bin/rm', ['-rf', s.dir]); // not fs.rm: inside Electron it trips over app.asar
  // A quit or a crash mid-download leaves its staging folder next to the app: remove any but `keep`.
  const sweep = keep => {
    const parent = path.dirname(bundle);
    try {
      for (const name of fs.readdirSync(parent)) {
        const dir = path.join(parent, name);
        if (name.startsWith('.eranterm-update-') && dir !== keep) drop({ dir });
      }
    } catch (e) { u.emit('error', e); }
  };
  feed.autoDownload = false;
  feed.on('error', e => u.emit('error', e));
  u.autoInstallOnAppQuit = true;
  u.checkForUpdates = async () => {
    const r = await feed.checkForUpdates();
    if (r?.isUpdateAvailable) info = r.updateInfo;
    return r;
  };
  u.downloadUpdate = async token => {
    const { version, files } = info;
    const file = files.find(f => f.url.endsWith('-arm64-mac.zip'));
    if (!file) throw new Error('This release has no macOS package.');
    const abort = new AbortController();
    token.once('cancel', () => abort.abort());
    const next = await stage(`${base}/v${version}/${file.url}`, file.sha512, bundle, { signal: abort.signal, onProgress: p => u.emit('download-progress', p) });
    if (token.cancelled) return drop(next); // cancelled while unpacking
    if (staged) drop(staged);
    staged = next;
    u.emit('update-downloaded', { version });
  };
  u.quitAndInstall = () => { relaunch = true; app.quit(); };
  app.on('will-quit', () => {
    const install = staged && u.autoInstallOnAppQuit;
    if (install) try { swap(staged, relaunch); } catch (e) { u.emit('error', e); }
    sweep(install ? staged.dir : ''); // swap() removes its own folder once we have exited
  });
  sweep(); // left by a run that was killed
  return u;
}

module.exports = { bundlePath, stage, swap, adapter };
