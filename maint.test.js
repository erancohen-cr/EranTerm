const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { killCmd, SCAN_CMD, parseScan, cleanCmd } = require('./maint');

test('killCmd only accepts a single real PID', () => {
  assert.strictEqual(killCmd(1234, false), 'kill -TERM 1234');
  assert.strictEqual(killCmd('1234', true), 'kill -KILL 1234');
  for (const bad of [0, 1, -1, '12; rm -rf /', '1e3x', 3.5, null]) assert.throws(() => killCmd(bad), /Refusing/);
});

test('disk scan runs read-only here and parses', () => {
  const r = parseScan(execFileSync('sh', ['-c', SCAN_CMD]).toString()); // scan never deletes
  assert.deepStrictEqual(r.map(i => i.id), ['tmp', 'oldlogs', 'journal', 'pkg']);
  for (const i of r) assert.ok(Number.isInteger(i.bytes) && i.bytes >= 0, `${i.id}: ${i.bytes}`);
  assert.strictEqual(parseScan('garbage')[0].bytes, null);
});

test('cleanCmd uses only known categories', () => {
  assert.match(cleanCmd(['tmp']), /^find \/tmp \/var\/tmp .* -delete/);
  assert.doesNotMatch(cleanCmd(['tmp']), /journalctl/);
  assert.throws(() => cleanCmd(['rm -rf /']), /Nothing selected/);
  assert.throws(() => cleanCmd([]), /Nothing selected/);
});

// A fake ssh2 connection: the command gets a pty, prints `script` (sudo's side), and sees what we type.
const { execPty, SUDO_MARK } = require('./maint');
const { EventEmitter } = require('node:events');
function fakeConn(script) {
  const typed = [];
  return { typed, exec(cmd, opts, cb) {
    const st = new EventEmitter();
    st.write = d => { typed.push(d); script.onInput?.(st, d); };
    st.close = () => st.emit('close', null);
    assert.ok(opts.pty, 'runs on a pty');
    cb(null, st);
    setImmediate(() => script.start(st));
  } };
}
test('pty sudo: types the password at the prompt, returns only what follows', async () => {
  const c = fakeConn({ start: st => st.emit('data', `[sudo] ${SUDO_MARK}`), onInput: st => { st.emit('data', '\r\n{"a":1}\r\n{"b":2}\r\n'); st.emit('close', 0); } });
  assert.strictEqual(await execPty(c, 'sudo -p x docker ps', 'pw'), '{"a":1}\n{"b":2}\n');
  assert.deepStrictEqual(c.typed, ['pw\n']);
});
test('pty sudo: passwordless runs straight; a failing command rejects with its output', async () => {
  assert.strictEqual(await execPty(fakeConn({ start: st => { st.emit('data', 'ok\r\n'); st.emit('close', 0); } }), 'x', null), 'ok\n');
  await assert.rejects(execPty(fakeConn({ start: st => { st.emit('data', 'boom\r\n'); st.emit('close', 1); } }), 'x', 'pw'), /boom/);
});
test('pty sudo: wrong password or none saved stops at the next prompt', async () => {
  const c = fakeConn({ start: st => st.emit('data', SUDO_MARK), onInput: st => st.emit('data', `\r\nSorry, try again.\r\n${SUDO_MARK}`) });
  await assert.rejects(execPty(c, 'x', 'bad'), e => e.rejected && /rejected/.test(e.message));
  assert.deepStrictEqual(c.typed, ['bad\n']); // typed once, never again
  const n = fakeConn({ start: st => st.emit('data', SUDO_MARK) });
  await assert.rejects(execPty(n, 'x', null), e => e.needsPassword);
  assert.deepStrictEqual(n.typed, []);
});
