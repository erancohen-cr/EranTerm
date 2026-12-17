const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { SCREEN_LS_CMD, parseScreens, screenNameError, screenNewCmd, screenAttachCmd, screenActionCmd } = require('./screens');

test('screen -ls: with and without dates, attached, multi-user and dead', () => {
  const l = parseScreens('There are screens on:\r\n\t12345.web\t(12/16/26 10:11:12)\t(Detached)\r\n\t99.api\t(Attached)\r\n\t77.pts-0.host\t(12/01/2026 09:00:00 AM)\t(Multi, attached)\r\n\t5.old\t(Dead ???)\r\n4 Sockets in /run/screen/S-me.\r\n');
  assert.deepStrictEqual(l.map(x => [x.id, x.name, x.state, x.created]), [
    ['99.api', 'api', 'attached', ''], ['5.old', 'old', 'dead', ''],
    ['77.pts-0.host', 'pts-0.host', 'attached', '12/01/2026 09:00:00 AM'], ['12345.web', 'web', 'detached', '12/16/26 10:11:12']]);
});

test('screen -ls: none, not installed, and an error', () => {
  assert.deepStrictEqual(parseScreens('No Sockets found in /run/screen/S-me.\n\n'), []);
  assert.throws(() => parseScreens('ERANTERM_NO_SCREEN\n'), /not installed/);
  assert.throws(() => parseScreens("Cannot make directory '/run/screen': Permission denied\n"), /Permission denied/);
});

test('names: what is refused', () => {
  assert.strictEqual(screenNameError('build_1-a'), '');
  for (const bad of ['', 'a b', '-x', 'a;reboot', '$(id)', 'a.b', 'x'.repeat(61)]) assert.ok(screenNameError(bad), bad);
  assert.match(screenNameError('web', ['web']), /already exists/);
});

test('commands: join an attached screen, quote odd ids, refuse control characters', () => {
  assert.strictEqual(screenNewCmd('web'), 'screen -S web');
  assert.throws(() => screenNewCmd('a;b'));
  assert.strictEqual(screenAttachCmd({ id: '1.web', state: 'detached' }), 'screen -r 1.web');
  assert.strictEqual(screenAttachCmd({ id: '1.web', state: 'attached' }), 'screen -x 1.web');
  assert.strictEqual(screenAttachCmd({ id: "1.a'; id", state: 'detached' }), "screen -r '1.a'\\''; id'");
  assert.throws(() => screenAttachCmd({ id: '1.a\rreboot', state: 'detached' }));
  assert.throws(() => screenActionCmd('quit', 'web'));
  assert.throws(() => screenActionCmd('rename', '1.web', 'a b'));
  assert.throws(() => screenActionCmd('boom', '1.web'));
});

test('commands are valid sh after quoting', { skip: process.platform === 'win32' }, () => {
  for (const c of [SCREEN_LS_CMD, screenActionCmd('quit', "1.a'b c"), screenActionCmd('detach', '1.web'), screenActionCmd('wipe', '1.web'), screenActionCmd('rename', '1.web', 'api')]) {
    execFileSync('sh', ['-n', '-c', c]);
    execFileSync('sh', ['-n', '-c', execFileSync('sh', ['-c', c.replace(/^sh -c/, 'printf %s')]).toString()]);
  }
});
