'use strict';

// Tests for the release gate that requires a manual check in Vortex.
//
// The gate itself lives in scripts/vortex-check.js so the rule can be tested without
// starting Vortex or a git process.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const {
  parseRecord,
  runtimeChanges,
  staleMessage,
} = require(path.join(__dirname, '..', 'scripts', 'vortex-check.js'));

test('parseRecord reads the commit and the date', () => {
  const record = parseRecord('# Record\n\n- Commit: ABC1234def\n- Date: 2026-12-09\n');

  assert.deepEqual(record, { commit: 'abc1234def', date: '2026-12-09' });
});

test('parseRecord reads a record without a date', () => {
  assert.deepEqual(parseRecord('- Commit: abc1234\n'), { commit: 'abc1234', date: undefined });
});

test('parseRecord returns undefined without a commit line', () => {
  assert.equal(parseRecord('# Record\n\n- Date: 2026-12-09\n'), undefined);
  assert.equal(parseRecord(''), undefined);
  assert.equal(parseRecord(undefined), undefined);
});

test('runtimeChanges keeps the files that invalidate a check', () => {
  const changed = [
    'docs/verifying-in-vortex.md',
    'lib/unimap.js',
    'index.js',
    'test/unimap.test.js',
    'scripts/release.js',
  ];

  assert.deepEqual(runtimeChanges(changed), ['lib/unimap.js', 'index.js']);
});

test('runtimeChanges accepts Windows separators', () => {
  assert.deepEqual(runtimeChanges(['lib\\installer.js']), ['lib\\installer.js']);
});

test('runtimeChanges finds nothing in a docs and tests change', () => {
  assert.deepEqual(runtimeChanges(['docs/invariants.md', 'test/ba2.test.js']), []);
});

test('staleMessage names the runtime files and the command', () => {
  const message = staleMessage(['lib/unimap.js']);

  assert.ok(message.includes('lib/unimap.js'));
  assert.ok(message.includes('npm run record:vortex'));
});
