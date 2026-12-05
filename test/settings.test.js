'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const {
  settingsReducer,
  SET_REMOVE_DISABLED_ARCHIVES,
  SET_KEEP_INI_ON_UPDATE,
} = require(path.join(__dirname, '..', 'lib', 'settings.js'));
test.after(() => stub.restore());

test('both toggles default to on and nothing is pruned yet', () => {
  assert.deepEqual(settingsReducer.defaults, {
    removeDisabledArchives: true,
    keepIniOnUpdate: true,
    hudModLoaderPrunedLines: [],
  });
});

test('the archive toggle honours the action payload without mutating the old state', () => {
  const before = { removeDisabledArchives: true };
  const reduce = settingsReducer.reducers[SET_REMOVE_DISABLED_ARCHIVES];

  const after = reduce(before, false);

  assert.equal(after.removeDisabledArchives, false);
  assert.equal(before.removeDisabledArchives, true, 'previous state must stay untouched');
  assert.notEqual(after, before);
});

test('the keep-.ini toggle honours the action payload and leaves the other setting alone', () => {
  const before = { removeDisabledArchives: false, keepIniOnUpdate: true };
  const reduce = settingsReducer.reducers[SET_KEEP_INI_ON_UPDATE];

  const after = reduce(before, false);

  assert.equal(after.keepIniOnUpdate, false);
  assert.equal(after.removeDisabledArchives, false, 'the other setting must survive');
  assert.equal(before.keepIniOnUpdate, true);
});
