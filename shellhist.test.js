const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');
const { parseHist, UNIX_CMD, MARK } = require('./shellhist');

const file = (name, body) => `${MARK} /home/u/${name}\n${body}\n`;

test('bash: plain and with HISTTIMEFORMAT, newest first, duplicates keep the latest', () => {
  const h = parseHist(file('.bash_history', 'ls\n#1700000000\ncd /tmp\nls\n\n'));
  assert.deepStrictEqual(h, [{ c: 'ls', sh: 'bash', ln: 3 }, { c: 'cd /tmp', t: 1700000000000, sh: 'bash', ln: 2 }]);
});

test('zsh extended history with a multi-line command', () => {
  const h = parseHist(file('.zsh_history', ': 1700000001:0;git status\n: 1700000002:0;for i in 1 2\\\ndo echo $i\\\ndone'));
  assert.deepStrictEqual(h, [{ c: 'for i in 1 2\ndo echo $i\ndone', t: 1700000002000, d: 0, sh: 'zsh', ln: 2 }, { c: 'git status', t: 1700000001000, d: 0, sh: 'zsh', ln: 1 }]);
});

test('fish history with escapes', () => {
  const h = parseHist(file('.local/share/fish/fish_history', '- cmd: echo a\\nb\n  when: 1700000003\n- cmd: pwd\n  when: 1700000004\n  paths:\n    - /tmp'));
  assert.deepStrictEqual(h, [{ c: 'pwd', t: 1700000004000, sh: 'fish', ln: 2 }, { c: 'echo a\nb', t: 1700000003000, sh: 'fish', ln: 1 }]);
});

test('PowerShell PSReadLine: CRLF and backtick continuation', () => {
  const out = `${MARK} C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\PowerShell\\PSReadLine\\ConsoleHost_history.txt\r\nGet-Process\r\nGet-Service |`+'`'+`\r\n  Where Status -eq Running\r\n`;
  assert.deepStrictEqual(parseHist(out), [{ c: 'Get-Service |\n  Where Status -eq Running', sh: 'PowerShell', ln: 2 }, { c: 'Get-Process', sh: 'PowerShell', ln: 1 }]);
});

test('nothing found / noise before the first marker', () => {
  assert.deepStrictEqual(parseHist(''), []);
  assert.deepStrictEqual(parseHist('motd text\n'), []);
});

test('UNIX_CMD reads the history files under $HOME', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-'));
  fs.writeFileSync(path.join(home, '.bash_history'), 'uptime\nwhoami\n');
  fs.writeFileSync(path.join(home, '.zsh_history'), ': 1700000000:0;df -h\n');
  const out = execSync(UNIX_CMD, { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  assert.deepStrictEqual(parseHist(out).map(x => x.c).sort(), ['df -h', 'uptime', 'whoami']);
  fs.rmSync(home, { recursive: true });
});
