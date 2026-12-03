'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const { settingsReducer, SET_REMOVE_DISABLED_ARCHIVES } =
  require(path.join(__dirname, '..', 'lib', 'settings.js'));
test.after(() => stub.restore());

test('the toggle defaults to on', () => {
  assert.deepEqual(settingsReducer.defaults, { removeDisabledArchives: true });
});

test('the reducer honours the action payload without mutating the old state', () => {
  const before = { removeDisabledArchives: true };
  const reduce = settingsReducer.reducers[SET_REMOVE_DISABLED_ARCHIVES];

  const after = reduce(before, false);

  assert.equal(after.removeDisabledArchives, false);
  assert.equal(before.removeDisabledArchives, true, 'previous state must stay untouched');
  assert.notEqual(after, before);
});
