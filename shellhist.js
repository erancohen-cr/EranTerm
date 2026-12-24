// Import a server's own shell history (whatever shell / OS) into its History panel.
// Unix: bash, zsh, fish, ash/sh, mksh, csh history files of the SSH user. Windows: PowerShell's PSReadLine history
// (cmd.exe keeps none). Each file is sent after a marker line so the parser knows its format.
const { psCommand } = require('./winlogs');

const MARK = '@@ERANTERM_HIST@@';
const MAX = 5000;
const UNIX_FILES = ['.bash_history', '.zsh_history', '.zhistory', '.local/share/fish/fish_history', '.ash_history', '.sh_history', '.mksh_history', '.history'];
// sh -c: the login shell may be fish / csh, where for/do would not parse
const UNIX_CMD = `sh -c 'for f in ${UNIX_FILES.map(f => `"$HOME/${f}"`).join(' ')}; do [ -r "$f" ] && { echo "${MARK} $f"; cat "$f"; echo; }; done; true'`;
const WIN_CMD = psCommand(`[Console]::OutputEncoding = [Text.Encoding]::UTF8
$d = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $env:USERPROFILE 'AppData\\Roaming' }
Get-ChildItem -LiteralPath (Join-Path $d 'Microsoft\\Windows\\PowerShell\\PSReadLine') -Filter '*_history.txt' -ErrorAction SilentlyContinue |
  ForEach-Object { '${MARK} ' + $_.FullName; Get-Content -LiteralPath $_.FullName -Encoding UTF8 }`);

const histCmd = win => (win ? WIN_CMD : UNIX_CMD);

// One file's lines -> [{ c, t? }] oldest first. cont: the char that ends a line continued on the next
// (zsh writes "\", PSReadLine "`"). zsh extended lines are ": <epoch>:<secs>;cmd"; bash with HISTTIMEFORMAT puts "#<epoch>" first.
function parseLines(lines, cont) {
  const out = [];
  let t, d, buf = null;
  const push = () => { out.push({ c: buf, ...(t && { t }), ...(d !== undefined && { d }) }); buf = null; t = d = undefined; };
  for (const l of lines) {
    if (buf === null) {
      const b = /^#(\d{9,11})$/.exec(l), z = /^: (\d{9,11}):(\d+);(.*)$/.exec(l);
      if (b) { t = +b[1] * 1000; continue; }
      buf = z ? z[3] : l;
      if (z) { t = +z[1] * 1000; d = +z[2]; }
    } else buf += '\n' + l;
    if (cont && buf.endsWith(cont)) { buf = buf.slice(0, -1); continue; }
    push();
  }
  if (buf !== null) push();
  return out;
}

// fish: "- cmd: <escaped>" then "  when: <epoch>"
function parseFish(lines) {
  const out = [];
  for (const l of lines) {
    const m = /^- cmd: (.*)$/.exec(l), w = /^\s+when: (\d+)/.exec(l);
    if (m) out.push({ c: m[1].replace(/\\(\\|n)/g, (_, x) => (x === 'n' ? '\n' : '\\')) });
    else if (w && out.length) out[out.length - 1].t = +w[1] * 1000;
  }
  return out;
}

const shellOf = file => (/_history\.txt$/i.test(file) ? 'PowerShell'
  : /fish_history$/.test(file) ? 'fish' : /zsh|zhistory/.test(file) ? 'zsh' : /\.(bash|ash|mksh|sh)_history$/.exec(file)?.[1] || 'csh');

// Output of histCmd -> [{ c, t?, d? (seconds, zsh), sh (shell), ln (number in that shell's history) }] newest first, one entry per command (its latest run), at most MAX.
function parseHist(out) {
  const all = [];
  for (const part of String(out).split(MARK).slice(1)) {
    const nl = part.indexOf('\n'), file = (nl < 0 ? part : part.slice(0, nl)).trim();
    const lines = (nl < 0 ? '' : part.slice(nl + 1)).replace(/\r/g, '').split('\n');
    const sh = shellOf(file);
    const got = sh === 'fish' ? parseFish(lines) : parseLines(lines, sh === 'PowerShell' ? '`' : sh === 'zsh' ? '\\' : null);
    all.push(...got.filter(x => x.c.trim()).map((x, i) => ({ ...x, sh, ln: i + 1 })));
  }
  const seen = new Set(), res = [];
  for (const x of all.reverse()) {
    const c = x.c.trim();
    if (!c || seen.has(c)) continue;
    seen.add(c);
    res.push({ ...x, c });
    if (res.length >= MAX) break;
  }
  return res;
}

module.exports = { histCmd, parseHist, UNIX_CMD, WIN_CMD, MARK };
