'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { install, createStubModules } = require('./helpers/vortex-stub');

const baseVortexApi = createStubModules()['vortex-api'];

const walked = [];
const dispatched = [];
let failWalkFor = null;

const stub = install({
  'vortex-api': {
    ...baseVortexApi,
    selectors: { ...baseVortexApi.selectors, installPath: () => 'C:/staging' },
    util: {
      ...baseVortexApi.util,
      walk: async (dir, callback) => {
        walked.push(dir);
        if (failWalkFor && dir.endsWith(failWalkFor)) {
          throw new Error('staging folder is gone');
        }
        callback(path.join(dir, 'MyMod.ba2'));
        callback(path.join(dir, 'textures', 'foo.dds'));
      },
    },
  },
});

const { migrate200 } = require(path.join(__dirname, '..', 'lib', 'migration.js'));

test.after(() => stub.restore());

test.beforeEach(() => {
  walked.length = 0;
  dispatched.length = 0;
  failWalkFor = null;
});

function makeApi({ discovered = true, mods = { m1: { id: 'm1', installationPath: 'MyMod 1' } } } = {}) {
  return {
    getState: () => ({
      settings: {
        gameMode: {
          discovered: discovered ? { fallout76: { path: 'C:/Games/Fallout76' } } : {},
        },
      },
      persistent: { mods: { fallout76: mods } },
    }),
    awaitUI: async () => {},
    store: { dispatch: (action) => dispatched.push(action) },
  };
}

// A migration that never settles is the bug this guards: the old implementation
// built promises whose executor never called resolve. Racing a timer turns a hang
// into a failing test instead of a test run that never finishes.
function withTimeout(promise, ms = 2000) {
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error(`migrate200 did not settle within ${ms}ms`)), ms);
    }),
  ]);
}

test('migrate200 records ba2archives and settles', async () => {
  await withTimeout(migrate200(makeApi(), '1.9.0'));

  assert.deepEqual(dispatched.map((action) => action.key), ['ba2archives']);
  assert.equal(dispatched[0].type, 'SET_MOD_ATTRIBUTE');
  assert.equal(dispatched[0].modId, 'm1');
  assert.deepEqual(dispatched[0].value, ['MyMod.ba2']);
});

test('migrate200 skips a mod whose folder cannot be walked and still migrates the rest', async () => {
  failWalkFor = 'Broken';
  const api = makeApi({
    mods: {
      broken: { id: 'broken', installationPath: 'Broken' },
      fine: { id: 'fine', installationPath: 'Fine' },
    },
  });

  await withTimeout(migrate200(api, '1.0.0'));

  assert.equal(walked.length, 2);
  assert.deepEqual(dispatched.map((action) => action.modId), ['fine']);
});

test('migrate200 does nothing on versions that already have the attribute', async () => {
  await withTimeout(migrate200(makeApi(), '2.0.0'));

  assert.deepEqual(walked, []);
  assert.deepEqual(dispatched, []);
});

test('migrate200 does nothing when Fallout 76 was never discovered', async () => {
  await withTimeout(migrate200(makeApi({ discovered: false }), '1.9.0'));

  assert.deepEqual(walked, []);
});

test('migrate200 does nothing when no mods are installed', async () => {
  await withTimeout(migrate200(makeApi({ mods: {} }), '1.9.0'));

  assert.deepEqual(walked, []);
});
