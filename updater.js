// Background update: the one state the footer and the progress window draw, plus cancel and app-log lines.
// phase: idle | dev | checking | current | available (macOS) | downloading | ready | deferred | cancelled | error
// auto: download as soon as a version is found; canDownload: false = this copy can only point at the download page.
function createUpdater({ updater, Token, auto, canDownload, packaged, log, changed }) {
  let st = { phase: 'idle' }, token = null, running = null, skip = '', logged = 0;
  const set = next => { st = next; changed(st); };
  const msg = e => String(e?.message || e).split('\n')[0];
  const downloaded = s => s.phase === 'ready' || s.phase === 'deferred';
  updater.autoDownload = false; // we start it ourselves, so there is a token to cancel it with

  updater.on('error', e => log(`error: ${msg(e)}`)); // no listener = crash on 'error'
  updater.on('download-progress', p => {
    if (st.phase !== 'downloading' || token.cancelled) return;
    const percent = Math.floor(p.percent);
    set({ ...st, percent, transferred: p.transferred, total: p.total, speed: p.bytesPerSecond });
    if (percent >= logged + 10) { logged = percent - (percent % 10); log(`downloading v${st.version}: ${percent}%`); }
  });
  updater.on('update-downloaded', i => {
    if (token?.cancelled) return;
    log(`v${i.version} downloaded, installs on application restart or quit`);
    set({ phase: 'ready', version: i.version });
  });

  async function download() {
    const { version } = st;
    if (!canDownload || !version || st.phase === 'downloading') return;
    const mine = token = new Token();
    skip = ''; logged = 0;
    updater.autoInstallOnAppQuit = true;
    log(`download started: v${version}`);
    set({ phase: 'downloading', version, percent: 0 });
    await running?.catch(() => {}); // a cancelled download must settle first, or the library hands that one back
    if (mine.cancelled) return;
    try { await (running = updater.downloadUpdate(mine)); } catch (e) {
      if (mine.cancelled) return;
      log(`download failed: ${msg(e)}`);
      set({ phase: 'error', version, error: msg(e) });
    }
  }

  async function check(manual = false) {
    if (!packaged) { if (manual) set({ phase: 'dev' }); return; }
    if (st.phase === 'checking' || st.phase === 'downloading') return;
    const prev = st;
    log(`check started (${manual ? 'manual' : 'automatic'})`);
    set({ phase: 'checking' });
    try {
      const r = await updater.checkForUpdates();
      const version = r?.updateInfo?.version;
      if (!r?.isUpdateAvailable) {
        log('up to date');
        set(downloaded(prev) ? prev : { phase: 'current' });
      } else if (downloaded(prev) && prev.version === version) set(prev);
      else {
        log(`v${version} is available`);
        if (!auto) set({ phase: 'available', version, inApp: canDownload });
        else if (version === skip && !manual) set({ phase: 'cancelled', version });
        else { set({ phase: 'available', version }); download(); }
      }
      return version;
    } catch (e) {
      log(`check failed: ${msg(e)}`);
      set(downloaded(prev) ? prev : { phase: 'error', error: msg(e) });
    }
  }

  // Stops a running download at once (whatever the library does next is ignored), or keeps a
  // downloaded one from installing on quit.
  function cancel() {
    const { phase, version } = st;
    if (phase !== 'downloading' && phase !== 'ready') return;
    updater.autoInstallOnAppQuit = false;
    if (phase === 'ready') { log(`install on quit turned off for v${version}`); return set({ phase: 'deferred', version }); }
    token.cancel();
    skip = version; // automatic checks leave it alone until the user asks again
    log(`download cancelled by user: v${version} at ${st.percent}%`);
    set({ phase: 'cancelled', version });
  }

  function install() {
    if (!downloaded(st)) return;
    log(`restarting to install v${st.version}`);
    updater.autoInstallOnAppQuit = true;
    updater.quitAndInstall();
  }

  return { check, download, cancel, install, state: () => st };
}
module.exports = { createUpdater };
