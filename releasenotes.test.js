const test = require('node:test');
const assert = require('node:assert');
const { splashFor } = require('./releasenotes');

test("what's new: once after an upgrade, never on a fresh install", () => {
  const f = (seen, existing, current) => splashFor({ seen, existing, current, notes: '0.1.34' });
  assert.deepStrictEqual(f('0.1.33', true, '0.1.34'), { from: '0.1.33' });
  assert.deepStrictEqual(f('', true, '0.1.34'), { from: '' }); // upgraded from a build that recorded nothing
  assert.strictEqual(f('', false, '0.1.34'), null); // fresh install
  assert.strictEqual(f('0.1.34', true, '0.1.34'), null); // seen
  assert.strictEqual(f('0.1.34', true, '0.1.35'), null); // release without new notes
  assert.strictEqual(f('0.1.9', true, '0.1.33'), null); // notes are for a later release
  assert.ok(f('0.1.9', true, '0.1.100'));
});
