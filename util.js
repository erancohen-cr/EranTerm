// Shared by main (require) and renderer (<script>).
// 1536 -> "1.5 K"; shared by the File Manager and the Action Log.
const fmtSize = n => {
  if (n == null) return '—';
  const u = ['B', 'K', 'M', 'G', 'T'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(1) : n) + ' ' + u[i];
};
// Action Log "Type" column: what kind of thing an action is about. Derived from the action name, so old entries get it
// too; a record carries its own `type` where the name can't tell (vCenter move: VM or Folder).
const ENTITY_TYPES = { server: 'Server', user: 'User', group: 'Group', env: 'Environment', script: 'Script', deployment: 'Deployment',
  settings: 'Settings', account: 'Account', team: 'Team', connect: 'Server', desktop: 'Server', maintenance: 'Server', file: 'File',
  process: 'Process', capture: 'Server', log: 'Log', actions: 'Action Log', feedback: 'Feedback', vcenter: 'VM', mcp: 'AI access' };
function entityType({ action = '', type }) {
  const [cat, verb, sub] = action.split('.');
  if (type) return type;
  if (action === 'file.mkdir' || action === 'vcenter.createFolder' || action === 'vcenter.renameFolder') return 'Folder';
  if (cat === 'vcenter' && ['add', 'edit', 'delete'].includes(verb) && !sub) return 'vCenter';
  if (cat === 'team' && sub) return ENTITY_TYPES[verb] || (verb === 'vars' ? 'Variables' : 'Team');
  return ENTITY_TYPES[cat] || '';
}
const shq = s => `'${String(s).replace(/'/g, `'\\''`)}'`; // POSIX single-quote for remote shell commands

// Raw terminal output -> plain text (terminal recorder): drops escape sequences, applies backspace and carriage return.
// ponytail: full-screen apps (vim, top) redraw with cursor moves, so they record as scrambled text; fine for shell sessions.
function plainText(raw) {
  let s = String(raw)
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '') // OSC (window title, …)
    .replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '') // CSI (colors, cursor)
    .replace(/\x1b[()][0-9A-Za-z]|\x1b[^[\]()]/g, ''); // charset + other 2-byte escapes
  while (/[^\n\x08]\x08/.test(s)) s = s.replace(/[^\n\x08]\x08/g, '');
  return s.split('\n').map(l => l.replace(/\r+$/, '').split('\r').pop().replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')).join('\n');
}

function logLevel(line) {
  if (/\b(ERROR|ERR|FATAL|CRIT(ICAL)?|SEVERE)\b/i.test(line)) return 'error';
  if (/\bWARN(ING)?\b/i.test(line)) return 'warn';
  if (/\bINFO\b/i.test(line)) return 'info';
  if (/\b(DEBUG|TRACE)\b/i.test(line)) return 'debug';
  return '';
}

// Timestamp of a log line in ms, or null. Looks only near the start so dates inside messages don't count.
// ponytail: ISO / syslog / Apache formats only; add patterns here as new log formats show up.
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function parseLogTime(line, now = Date.now()) {
  const head = String(line).slice(0, 64);
  let m = head.match(/(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:[.,]\d+)?\s*(Z|[+-]\d\d:?\d\d)?/);
  if (m) {
    const tz = m[7] ? (m[7] === 'Z' ? 'Z' : m[7].replace(/^([+-]\d\d):?(\d\d)$/, '$1:$2')) : '';
    const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${tz}`); // no tz = local time
    return Number.isNaN(t) ? null : t;
  }
  m = head.match(/(\d\d)\/([A-Za-z]{3})\/(\d{4}):(\d\d):(\d\d):(\d\d)(?: ([+-])(\d\d)(\d\d))?/); // Apache
  if (m && m[2].toLowerCase() in MONTHS) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (!m[7]) return new Date(+m[3], mon, +m[1], +m[4], +m[5], +m[6]).getTime();
    const off = (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) * 60000;
    return Date.UTC(+m[3], mon, +m[1], +m[4], +m[5], +m[6]) - off;
  }
  m = head.match(/\b([A-Za-z]{3})\s+(\d{1,2}) (\d\d):(\d\d):(\d\d)\b/); // syslog: no year, local time
  if (m && m[1].toLowerCase() in MONTHS) {
    const y = new Date(now).getFullYear();
    const at = yr => new Date(yr, MONTHS[m[1].toLowerCase()], +m[2], +m[3], +m[4], +m[5]).getTime();
    return at(y) > now + 86400000 ? at(y - 1) : at(y); // "Dec 31" read in January is last year
  }
  return null;
}

// Log row visibility: must pass the time window, the level buttons and (in "only matches" mode) the search.
// t = line timestamp or null (lines without one always pass the time filter); levels empty = all.
function logRowVisible({ t, lv, text }, { cutoff = 0, levels = new Set(), term = '', onlyMatches = false }) {
  if (cutoff && t != null && t < cutoff) return false;
  if (levels.size && !levels.has(lv)) return false;
  return !(onlyMatches && term && !text.includes(term));
}

// File manager entry kind → icon + color. mode = POSIX mode bits from SFTP (may be missing).
const SCRIPT_EXT = /\.(sh|bash|zsh|ksh|fish|py|pl|rb|php|js|mjs|ts|lua|ps1|bat|cmd|command|run|bin|appimage)$/i;
const TEXT_EXT = /\.(txt|log|md|markdown|rst|conf|cfg|cnf|ini|toml|ya?ml|json|xml|csv|tsv|env|properties|service|socket|timer|html?|css|sql|out|err|pem|crt|key|pub|lock|gitignore|dockerignore|editorconfig)$/i;
const TEXT_NAMES = /^(\.?[\w-]*rc|\.profile|\.bash_\w+|\.zprofile|Makefile|Dockerfile|Vagrantfile|Procfile|README|LICENSE|CHANGELOG|hosts|passwd|group|fstab|crontab|authorized_keys|known_hosts|config)$/i;
const ARCHIVE_EXT = /\.(tar|tgz|gz|bz2|xz|zst|zip|7z|rar|rpm|deb|apk|dmg|pkg|iso|jar|war)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|svg|webp|ico|tiff?|heic)$/i;
function fileKind({ name, type, mode, link }) {
  if (type === 'dir') return 'dir';
  if (SCRIPT_EXT.test(name) || (mode != null && (mode & 0o111))) return 'exec';
  if (TEXT_EXT.test(name) || TEXT_NAMES.test(name)) return 'text';
  if (ARCHIVE_EXT.test(name)) return 'archive';
  if (IMAGE_EXT.test(name)) return 'image';
  if (link) return 'link';
  return 'file';
}

// File Manager paste onto a taken name: "a.txt" -> "a copy.txt", then "a copy 2.txt".
function copyName(name, n) {
  const dot = name.lastIndexOf('.'), i = dot > 0 ? dot : name.length;
  return `${name.slice(0, i)} copy${n > 1 ? ` ${n}` : ''}${name.slice(i)}`;
}
// File bytes -> text for the File Manager viewer; null when it looks binary. UTF-16 (common on Windows) needs its BOM.
function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  return buf.includes(0) ? null : new TextDecoder().decode(buf);
}

// ---------- AI providers ----------
// models = starting suggestions only. Catalogs change often: Settings → "Load models" asks the provider
// for its current list, and any model name can be typed.
const AI_PROVIDERS = {
  anthropic: { label: 'Claude (Anthropic)', env: 'ANTHROPIC_API_KEY', models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'] },
  openai: { label: 'ChatGPT (OpenAI)', env: 'OPENAI_API_KEY', models: ['gpt-5', 'gpt-5-mini'] },
  gemini: { label: 'Gemini (Google)', env: 'GEMINI_API_KEY', models: ['gemini-3.1-pro-preview'] },
  // No public chat API: runs the Cursor CLI (cursor-agent -p). Key optional: `cursor-agent login` also works.
  cursor: { label: 'Cursor (CLI)', env: 'CURSOR_API_KEY', cli: true, models: ['auto', 'gpt-5', 'sonnet-4.5', 'sonnet-4.5-thinking', 'opus-4.1', 'grok'] },
};
// `cursor-agent models` output -> ids: first id-like word per line, without "(current)"-style notes.
const parseCliModels = out => [...new Set(String(out).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n')
  .map(l => l.replace(/^[\s*•>-]+/, '').split(/\s+/)[0]).filter(m => m && validModel(m) && !/^(available|models?|tip|usage):?$/i.test(m)))];
// Accept what people paste: surrounding spaces/quotes and Gemini's "models/" prefix.
const normModel = m => String(m ?? '').trim().replace(/^["']|["']$/g, '').replace(/^models\//, '');
const validModel = m => /^[\w.:-]{1,80}$/.test(String(m)); // also keeps the Gemini URL path safe

// "List models" request per provider (used to fill the model picker and to test a key).
function buildModelsRequest(provider, key) {
  if (provider === 'anthropic') return { url: 'https://api.anthropic.com/v1/models?limit=100', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } };
  if (provider === 'openai') return { url: 'https://api.openai.com/v1/models', headers: { authorization: `Bearer ${key}` } };
  if (provider === 'gemini') return { url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', headers: { 'x-goog-api-key': key } };
  throw new Error(`Unknown AI provider: ${provider}`);
}
// Chat-capable model ids, newest-looking first.
function parseModels(provider, body) {
  let ids;
  if (provider === 'gemini') {
    ids = (body.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => normModel(m.name));
  } else {
    ids = (body.data || []).map(m => m.id);
    if (provider === 'openai') ids = ids.filter(id => /^(gpt|o\d|chatgpt)/.test(id) && !/(audio|realtime|transcribe|tts|image|search|embedding)/.test(id));
  }
  return [...new Set(ids.filter(validModel))].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

// One request shape per provider. Reasoning models spend output tokens on thinking, hence the floor.
function buildAiRequest(provider, { key, model, system, content, maxTokens }) {
  if (!AI_PROVIDERS[provider]) throw new Error(`Unknown AI provider: ${provider}`);
  if (!validModel(model)) throw new Error(`Invalid model name: ${model}`);
  const json = { 'content-type': 'application/json' };
  if (provider === 'anthropic') return {
    url: 'https://api.anthropic.com/v1/messages',
    headers: { ...json, 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] },
  };
  if (provider === 'openai') return {
    url: 'https://api.openai.com/v1/chat/completions',
    headers: { ...json, authorization: `Bearer ${key}` },
    body: { model, max_completion_tokens: Math.max(maxTokens, 4096), messages: [{ role: 'system', content: system }, { role: 'user', content }] },
  };
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    headers: { ...json, 'x-goog-api-key': key },
    body: {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: content }] }],
      generationConfig: { maxOutputTokens: Math.max(maxTokens, 4096) },
    },
  };
}

function parseAiResponse(provider, body) {
  if (provider === 'anthropic') return (body.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  if (provider === 'openai') return body.choices?.[0]?.message?.content || '';
  return (body.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
}

// SSH host keys, saved per server entry together with the address they were seen at.
// prev: what's stored (older builds stored just the fingerprint string). Changed keys are replaced
// automatically (user choice); `replaced` says so, and `moved` tells a new address apart from the
// same address presenting a new key (reinstall — or interception, hence the warning in the UI).
function hostKeyDecision(prev, addr, fp) {
  const old = typeof prev === 'string' ? { fp: prev, addr: '' } : prev || null;
  const store = { addr, fp };
  if (!old) return { store, replaced: false, moved: false, first: true };
  if (old.fp === fp) return { store, replaced: false, moved: false, first: false };
  return { store, replaced: true, moved: !!old.addr && old.addr !== addr, oldFp: old.fp, oldAddr: old.addr, first: false };
}

// .rdp files are line-based "key:type:value"; strip newlines so a value can't inject extra settings.
// No password: macOS Windows App can't read one from a file; it prompts and keeps it in its keychain.
function buildRdp({ host, port, username, domain }) {
  const clean = v => String(v ?? '').replace(/[\r\n]/g, '');
  const user = domain ? `${clean(domain)}\\${clean(username)}` : clean(username);
  return [
    `full address:s:${clean(host)}:${Number(port) || 3389}`,
    user && `username:s:${user}`,
    'screen mode id:i:1',          // windowed
    'dynamic resolution:i:1',      // resize desktop with the window
    'redirectclipboard:i:1',
    'audiomode:i:0',               // play sound locally
    'authentication level:i:2',    // warn (don't fail) on untrusted certificates
  ].filter(Boolean).join('\r\n') + '\r\n';
}

// Remote directory as a shell word: "~" / "~/x" expand to $HOME, everything else is quoted literally.
// ---- upload permissions (file manager, non-Windows servers) ----
// perms: null (server defaults), { keep: true } (the local permissions) or { mode: '644' } (these, as octal).
const permMode = perms => (perms && /^[0-7]{3}$/.test(perms.mode) ? parseInt(perms.mode, 8) : null);
// Folders get x wherever r is set, so a chosen 644 still lets you open them (755); like chmod's X.
const dirMode = m => m | ((m & 0o444) >> 2);
// Windows has no Unix modes: Node reports every file there as 0666, so "keep" would make uploads writable by everyone.
const usablePerms = (perms, platform) => (platform === 'win32' && perms?.keep ? null : perms);
// Remote command that unpacks a folder upload (tar.gz on stdin) into dir. { mode } is applied afterwards, see chmodCmd.
function untarCmd(dir, perms) {
  const d = remoteDir(dir);
  return `mkdir -p ${d} && tar ${perms?.keep ? 'xzpf' : 'xzf'} - -C ${d}`; // p: the local permissions, not the server's umask
}
// What a folder upload contains, as paths from its parent ('./dist/a.js'), so only these get the chosen mode and not
// files the server already had in that folder. Symlinks are left out: chmod would change the file they point to.
// Folders come deepest first, so a mode that locks a folder can't block the ones inside it.
function uploadEntries(local) {
  const fs = require('fs'), path = require('path');
  const files = [], dirs = [];
  const walk = (abs, rel) => {
    dirs.unshift(rel);
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(abs, e.name), `${rel}/${e.name}`);
      else if (e.isFile()) files.push(`${rel}/${e.name}`);
    }
  };
  if (fs.lstatSync(local).isDirectory()) walk(local, `./${path.basename(local)}`);
  return { files, dirs };
}
// Remote command that sets mode on the paths (relative to dir) it reads from stdin, separated by NUL.
const chmodCmd = (dir, mode) => `cd ${remoteDir(dir)} && xargs -0 chmod ${mode.toString(8).padStart(3, '0')}`;
// Action Log wording.
const permsNote = perms => (perms?.keep ? ' (permissions kept)' : permMode(perms) !== null ? ` (permissions ${perms.mode})` : '');

function remoteDir(d) {
  d = String(d ?? '').trim() || '~';
  if (d === '~') return '"$HOME"';
  if (d.startsWith('~/')) return `"$HOME"/${shq(d.slice(2))}`;
  return shq(d);
}

// ---- script variables: {{name}} in a script; the script's local value wins over the global one ----
const VAR_RE = /\{\{\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\}\}/g; // {{name}} or {{envkey.name}} // ponytail: {{.Names}} / {{json .X}} (docker/go templates) never match
// "name=value" lines <-> { name: value }. Blank lines and # comments are skipped.
function parseVars(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_]\w*)\s*=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}
const varsText = v => Object.entries(v || {}).map(([k, x]) => `${k}=${x}`).join('\n');
// Returns { text, missing }: unknown names stay as they are and are listed in missing.
// Lookup: script's own (local) > target environment (env) > global. {{key.name}} reads environment `key` directly
// (byKey: { envKey: { name: value } }).
function fillVars(text, local = {}, global = {}, env = {}, byKey = {}) {
  const missing = new Set();
  const out = String(text).replace(VAR_RE, (all, k) => {
    const [ek, name] = k.split('.');
    if (name !== undefined) {
      if (Object.hasOwn(byKey, ek) && Object.hasOwn(byKey[ek], name)) return byKey[ek][name];
      missing.add(k);
      return all;
    }
    if (Object.hasOwn(local, k)) return local[k];
    if (Object.hasOwn(env, k)) return env[k];
    if (Object.hasOwn(global, k)) return global[k];
    missing.add(k);
    return all;
  });
  return { text: out, missing: [...missing] };
}
// What Run types into a terminal for a script (variables already filled in).
function scriptKeys(body, { root = false, confirm = false, powershell = false } = {}) {
  body = String(body).replace(/\r\n/g, '\n').trimEnd();
  const end = confirm ? '' : '\r'; // confirm: leave the last line unsent so the user's Enter runs it
  // PowerShell: one line that works from cmd, PowerShell or sh (same as winlogs.js); root does not apply.
  // ponytail: the whole script sits on one command line, so very long scripts can hit the shell's line limit.
  if (powershell) {
    let utf16 = '';
    for (let i = 0; i < body.length; i++) { const c = body.charCodeAt(i); utf16 += String.fromCharCode(c & 255, c >> 8); }
    return `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${btoa(utf16)}${end}`;
  }
  if (!body.includes('\n') && !root) return body + end;
  // multi-line (or root): feed through a heredoc so blocks/functions run as one script
  const nl = body.indexOf('\n');
  const interp = body.startsWith('#!') ? body.slice(2, nl < 0 ? undefined : nl).trim() : 'sh';
  return `${root ? 'sudo ' : ''}${interp} -s <<'ERATERM_SCRIPT'\r${body.replace(/\n/g, '\r')}\rERATERM_SCRIPT${end}`;
}

// Option+←/→ on a command line: how many columns to move to reach the previous word start / the next word end
// (as in macOS text fields: punctuation like "/" or "-" separates words). cells: one string per column of the
// logical line ('' for the second half of a wide character), pos: the cursor column.
function wordSteps(cells, pos, dir) {
  const isWord = c => /[\p{L}\p{N}_]/u.test(c);
  let end = cells.length; while (end > 0 && !(cells[end - 1] || '').trim()) end--; // past the text: empty cells
  const at = i => cells[i] || '';
  let x = Math.min(pos, Math.max(end, pos)), n = 0;
  const step = () => { x += dir; if (at(dir < 0 ? x : x - 1) !== '') n++; }; // a wide character's empty half costs no keypress
  if (dir < 0) {
    while (x > 0 && !isWord(at(x - 1))) step();
    while (x > 0 && (isWord(at(x - 1)) || at(x - 1) === '')) step();
  } else {
    while (x < end && !isWord(at(x))) step();
    while (x < end && (isWord(at(x)) || at(x) === '')) step();
  }
  return n;
}

// GNU screen: does this command start (or reattach to) a screen session? cmd is what was typed, or the screen row
// at Enter (prompt included: the command is what follows the first "$ ", "# ", "% " or "> ").
function screenCmd(text, withPrompt = false) {
  let cmd = String(text);
  if (withPrompt) { const m = cmd.match(/^[^$#%>]*[$#%>]\s+(.*)$/); if (!m) return false; cmd = m[1]; }
  return /^(?:sudo\s+(?:-\S+(?:\s+[^-\s]\S*)?\s+)*)?(?:\S*\/)?screen(?:\s|$)/.test(cmd.trim());
}

// Localhost terminal history, newest first: [{ c: command, t: last used (ms) }]. Kept by number of commands or by days; pinned (p) ones always stay.
const LOCAL_HIST_MAX = 10000; // also the ceiling when kept by days
const clampInt = (v, max, def) => Math.min(max, Math.max(1, Math.floor(Number(v)) || def));
const histPolicy = (p = {}) => ({ by: p?.by === 'days' ? 'days' : 'count', count: clampInt(p?.count, LOCAL_HIST_MAX, 500), days: clampInt(p?.days, 3650, 30) });
function pruneHist(list, policy, now = Date.now()) {
  const p = histPolicy(policy);
  const l = list.map(x => (typeof x === 'string' ? { c: x, t: now } : x)); // entries saved before times were kept
  const since = p.by === 'days' ? now - p.days * 864e5 : -Infinity, max = p.by === 'days' ? LOCAL_HIST_MAX : p.count;
  let n = 0;
  return l.filter(x => x.p || (x.t > since && n++ < max));
}

// vCenter tasks & actions history: rows with the same k replace the older copy (a task changes as it runs);
// newest first by t, then pruned like the localhost history.
function mergeVcHist(list, rows, policy, now = Date.now()) {
  const byKey = new Map([...list, ...rows].map(r => [r.k, r]));
  return pruneHist([...byKey.values()].sort((a, b) => b.t - a.t), policy, now);
}

// Undocked History table. list is newest first: num counts from the oldest, date / time are local.
// ponytail: num is the position in the list, so it renumbers after a delete; store a sequence if it must stay.
const two = n => String(n).padStart(2, '0');
const histRows = list => list.map((x, i) => {
  const d = x.t ? new Date(x.t) : null;
  return { x, num: list.length - i, c: x.c, pin: x.p ? 'yes' : '', sh: x.sh || '', ln: x.ln ?? '', d: x.d ?? '',
    date: d ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` : '',
    time: d ? `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}` : '' };
});
// filters: { column: text } (date and shell match exactly). sort: { k, dir: 1 | -1 }, or null = pinned first, newest first.
function histView(rows, filters, sort) {
  const hit = rows.filter(r => Object.entries(filters).every(([k, v]) =>
    !v || (k === 'date' || k === 'sh' ? r[k] === v : String(r[k]).toLowerCase().includes(v.toLowerCase()))));
  if (!sort) return [...hit.filter(r => r.x.p), ...hit.filter(r => !r.x.p)];
  const val = r => (sort.k === 'date' ? r.x.t ?? '' : r[sort.k]);
  return hit.sort((a, b) => {
    const x = val(a), y = val(b);
    return (x === '') - (y === '') // blanks last, both directions
      || sort.dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)))
      || b.num - a.num;
  });
}
// A command from a server's history must not run as a formula when the CSV is opened in a spreadsheet.
const csvCell = v => { const s = String(v), safe = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return `"${safe.replace(/"/g, '""')}"`; };
const histCsv = (rows, cols) => [cols.map(c => csvCell(c.label)), ...rows.map(r => cols.map(c => csvCell(r[c.k])))].map(r => r.join(',')).join('\r\n');

// Nested groups. parents: { group: the group it is in }; a group without an entry is at the top.
// cleanParents drops the pairs ok(group, parent) refuses and those that would close a loop; the others expect its result.
function cleanParents(parents, ok = () => true) {
  const out = {};
  for (const [g, p] of Object.entries(parents || {})) {
    let up = p;
    while (up && up !== g) up = out[up];
    if (p && !up && ok(g, p)) out[g] = p;
  }
  return out;
}
const groupPath = (g, parents) => (parents[g] ? [...groupPath(parents[g], parents), parents[g]] : []); // the groups above it, top first
const subGroups = (g, parents) => Object.keys(parents).filter(k => parents[k] === g).sort((a, b) => a.localeCompare(b));
const groupsUnder = (g, parents) => [g, ...subGroups(g, parents).flatMap(k => groupsUnder(k, parents))]; // the group and all its subgroups
// names in tree order (each group followed by its subgroups); the groups above them are added when missing.
const groupTree = (names, parents) => {
  const all = new Set(names.flatMap(n => [...groupPath(n, parents), n]));
  return [...all].filter(n => !parents[n]).sort((a, b) => a.localeCompare(b)).flatMap(n => groupsUnder(n, parents)).filter(n => all.has(n));
};

// Manual order (servers dragged in All Servers). orderOf(item) -> the saved ids of its group, or undefined = not arranged.
// Items of an arranged group swap places among themselves; everything else stays put. Ids not in the saved order go last.
function arrange(items, bucketOf, orderOf) {
  const buckets = new Map();
  items.forEach((x, i) => {
    if (!orderOf(x)) return;
    const k = bucketOf(x);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(i);
  });
  const out = [...items];
  for (const slots of buckets.values()) {
    const order = orderOf(items[slots[0]]), rank = x => { const i = order.indexOf(x.id); return i < 0 ? order.length : i; };
    slots.map(i => items[i]).sort((a, b) => rank(a) - rank(b)).forEach((x, n) => { out[slots[n]] = x; });
  }
  return out;
}
// ids with id moved (or added) right before / after target.
function moveId(ids, id, target, after) {
  if (id === target) return [...ids];
  const out = ids.filter(x => x !== id), i = out.indexOf(target);
  out.splice(i < 0 ? out.length : i + (after ? 1 : 0), 0, id);
  return out;
}

// Right-click menus: one section order and one order inside each, for every menu. Callers list the items in any order;
// separators are added here. A new item id goes into this table (an unlisted one lands at the bottom).
const MENU_SECTIONS = [
  ['copy', 'paste', 'script'],                                        // clipboard
  ['open', 'fold', 'connect', 'bg', 'desktop', 'connectAll', 'reconnect', 'failed'], // open / connect
  ['add', 'addServers', 'sub', 'tabs', 'tgNew', 'tg', 'tgOut', 'ungroup'],          // add / group
  ['details', 'info', 'copyIp', 'copyName'],                          // information
  ['fav', 'star', 'mute', 'muteGroup'],                               // favorite / notifications
  ['edit', 'bulk', 'renameVm', 'renameFolder', 'move', 'host', 'refreshName', 'refreshNames', 'reload', 'byName'], // edit / refresh
  ['start', 'stop', 'suspend', 'reset', 'shutdown', 'reboot'],        // power
  ['snap', 'snaps', 'revertLast', 'deleteAll'],                                  // snapshots
  ['clone', 'multi'],                                                 // clone
  ['recStop', 'csv', 'appearance'],                                   // tools
  ['close', 'all', 'others', 'right'],                                // close
  ['del', 'delete', 'delServers'],                                    // delete, always last
];
const MENU_RANK = new Map(MENU_SECTIONS.flatMap((ids, s) => ids.map((id, i) => [id, [s, i]])));
function menuOrder(items) {
  const rank = it => MENU_RANK.get(it.id.split(':')[0]) || [MENU_SECTIONS.length, 0];
  const sorted = items.filter(i => !i.sep).sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1]);
  return sorted.flatMap((it, i) => (i && rank(it)[0] !== rank(sorted[i - 1])[0] ? [{ sep: true }, it] : [it]));
}

// Scripts panel "Show only OS-related": the tags that fit these servers' OS. null = an OS is unknown, so show all.
const LINUX_DISTROS = ['ubuntu', 'debian', 'rhel', 'redhat', 'centos', 'rocky', 'almalinux', 'fedora', 'amzn', 'ol', 'sles', 'suse', 'opensuse', 'alpine', 'arch'];
const OS_SCRIPT_TAGS = { linux: ['linux'], windows: ['windows', 'win'], macos: ['mac', 'macos', 'osx', 'darwin'] };
function osScriptTags(list) {
  if (!list.length || !list.every(s => OS_SCRIPT_TAGS[s?.os])) return null;
  return new Set(list.flatMap(s => {
    if (s.os !== 'linux') return OS_SCRIPT_TAGS[s.os];
    // its own distro and the ones it is like; a distro not detected yet matches any
    const own = `${s.osFlavor || ''} ${s.osLike || ''}`.toLowerCase().split(/\s+/).filter(Boolean);
    return ['linux', ...(own.length ? own : LINUX_DISTROS)];
  }));
}
// When each terminal line arrived. A mark { y, t } covers every line after the previous mark up to line y (the cursor when output
// ended), one per second at most. y counts from the first line ever; `gone` lines have since left the top of the scrollback.
class LineTimes {
  constructor() { this.marks = []; this.gone = 0; }
  add(row, t, empty = false) { // output just ended with the cursor on buffer row `row`; empty: nothing on that row yet
    const m = this.marks;
    let y = row + this.gone;
    while (m.length && m[m.length - 1].y >= y) m.pop(); // the cursor went back up: those lines are written again
    const last = m[m.length - 1];
    if (empty && (--y < this.gone || last?.y === y)) return; // the row gets its time when something is written on it
    if (last && Math.floor(last.t / 1000) === Math.floor(t / 1000)) last.y = y; else m.push({ y, t });
  }
  drop(n) { // n lines left the top of the scrollback
    this.gone += n;
    if (this.marks.length && this.marks[0].y < this.gone) this.marks.splice(0, this.find(this.gone));
  }
  find(y) { // index of the first mark at or after line y
    let lo = 0, hi = this.marks.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.marks[mid].y < y) lo = mid + 1; else hi = mid; }
    return lo;
  }
  at(row) { return this.marks[this.find(row + this.gone)]?.t ?? null; } // null: below the last output
  // A new width wraps lines differently, but keeps the unwrapped ones: take the marks as "n unwrapped lines above the cursor"…
  pack(wrapped, cursor) {
    const out = [];
    for (let i = this.marks.length - 1, y = cursor, n = 0; i >= 0; i--) {
      for (const to = this.marks[i].y - this.gone; y > to && y > 0; y--) if (!wrapped(y)) n++;
      out.push({ n, t: this.marks[i].t });
    }
    return out;
  }
  // …and put each back on the last row of its line.
  unpack(packed, wrapped, cursor) {
    const marks = [];
    let y = cursor, n = 0;
    for (const p of packed) {
      while (n < p.n && y >= 0) { if (!wrapped(y)) n++; y--; }
      if (y < 0) break;
      if (marks.length && marks[marks.length - 1].y === y) continue; // same line: the later time stays
      marks.push({ y, t: p.t });
    }
    this.gone = 0;
    this.marks = marks.reverse();
  }
}
// 14:03:22, with the date in front when it isn't today's
function lineTimeText(t, now = Date.now()) {
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${time}`;
}

if (typeof module !== 'undefined') module.exports = { LineTimes, lineTimeText, osScriptTags, permMode, dirMode, usablePerms, untarCmd, uploadEntries, chmodCmd, permsNote, menuOrder,
  arrange, moveId,
  cleanParents, groupPath, groupsUnder, groupTree,
  histPolicy, pruneHist, mergeVcHist, histRows, histView, histCsv,
  screenCmd, wordSteps, parseVars, varsText, fillVars, scriptKeys, fmtSize, entityType,
  shq, plainText, logLevel, parseLogTime, logRowVisible, fileKind, copyName, decodeText, buildRdp, remoteDir,
  AI_PROVIDERS, validModel, normModel, parseCliModels, buildAiRequest, parseAiResponse, buildModelsRequest, parseModels, hostKeyDecision,
};
