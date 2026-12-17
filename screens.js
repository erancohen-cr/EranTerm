// Screens module: list and manage the login user's GNU screen sessions over SSH (no agent).
// A session's id is screen's own "<pid>.<name>": the pid keeps two sessions with the same name apart.
const SCREEN_PATH = 'PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"; ';
const screenQuote = x => (/^[\w.@%+=:,-]+$/.test(x) ? x : `'${x.replace(/'/g, "'\\''")}'`);
const screenSh = script => `sh -c ${screenQuote(SCREEN_PATH + script)}`; // the login shell may be fish or csh
// `screen -ls` exits 1 in many versions even when it lists sessions, so its exit code says nothing.
const SCREEN_LS_CMD = screenSh('command -v screen >/dev/null 2>&1 || { echo ERANTERM_NO_SCREEN; exit 0; }; LC_ALL=C screen -ls 2>&1; exit 0');

// "\t35836.web\t(12/16/26 10:11:12)\t(Detached)" (older versions print no date) -> { id, pid, name, created, state }.
// state: attached | detached | dead. Throws when the output is an error rather than a list.
function parseScreens(out) {
  const text = String(out);
  if (text.includes('ERANTERM_NO_SCREEN')) throw new Error('GNU screen is not installed on this server. Install the "screen" package to use this tab.');
  const list = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s+(\d+)\.(.*?)\s+(\(.*\))\s*$/);
    if (!m) continue;
    const groups = [...m[3].matchAll(/\(([^()]*)\)/g)].map(g => g[1]);
    const st = groups[groups.length - 1] || '';
    list.push({
      id: `${m[1]}.${m[2]}`, pid: m[1], name: m[2], created: groups.slice(0, -1).find(g => /\d/.test(g)) || '',
      state: /dead|unreachable/i.test(st) ? 'dead' : /attached/i.test(st) ? 'attached' : 'detached',
    });
  }
  if (!list.length && text.trim() && !/No Sockets found/i.test(text)) throw new Error(text.trim());
  return list.sort((a, b) => a.name.localeCompare(b.name) || a.pid - b.pid);
}

// Why a name can't be used for a new or renamed screen ('' = fine). taken: names already in use.
function screenNameError(name, taken = []) {
  if (!name) return 'Enter a name.';
  if (!/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(name)) return 'Use letters, digits, - and _ only (no spaces).';
  if (name.length > 60) return 'Use at most 60 characters.';
  if (taken.includes(name)) return 'A screen with this name already exists.';
  return '';
}
const checkScreenName = name => { const e = screenNameError(name); if (e) throw new Error(e); return name; };
// Ids come from the server and end up on a command line (and are typed into a shell): no control characters.
function checkScreenId(id) {
  if (!/^\d+\.[^\x00-\x1f\x7f]+$/.test(id)) throw new Error(`Unexpected screen: ${id}`);
  return screenQuote(id);
}

// Typed into a terminal. An attached screen is joined (-x), which leaves whoever is in it connected.
const screenNewCmd = name => `screen -S ${checkScreenName(name)}`;
const screenAttachCmd = s => `screen ${s.state === 'attached' ? '-x' : '-r'} ${checkScreenId(s.id)}`;

// Run over SSH without a terminal. screen prints its errors on stdout: moved to stderr for the error message.
function screenActionCmd(action, id, name) {
  const x = checkScreenId(id);
  if (action === 'wipe') return screenSh(`screen -wipe ${x} >/dev/null 2>&1; exit 0`); // exits 1 like -ls
  const cmd = action === 'quit' ? `screen -S ${x} -X quit`
    : action === 'detach' ? `screen -d ${x}`
    : action === 'rename' ? `screen -S ${x} -X sessionname ${checkScreenName(name)}` : '';
  if (!cmd) throw new Error(`Unknown action: ${action}`);
  return screenSh(`o=$(${cmd} 2>&1) || { echo "$o" >&2; exit 1; }`);
}

if (typeof module !== 'undefined') module.exports = { SCREEN_LS_CMD, parseScreens, screenNameError, screenNewCmd, screenAttachCmd, screenActionCmd };
