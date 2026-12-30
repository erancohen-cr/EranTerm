// macOS self-update for unsigned builds (electron-updater can only install signed ones): download the release zip
// ourselves (no quarantine attribute, so Gatekeeper stays out of the way), check its sha512, swap the bundle on quit.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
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
async function stage(url, sha512, app) {
  const dir = fs.mkdtempSync(path.join(path.dirname(app), '.eranterm-update-'));
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Download failed (HTTP ${r.status})`);
    const zip = path.join(dir, 'update.zip');
    const hash = crypto.createHash('sha512');
    await pipeline(Readable.fromWeb(r.body), async function* (src) { for await (const c of src) { hash.update(c); yield c; } }, fs.createWriteStream(zip));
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

module.exports = { bundlePath, stage, swap };
