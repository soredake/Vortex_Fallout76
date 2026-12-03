'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const { default: main } = require(path.join(__dirname, '..', 'index.js'));
test.after(() => stub.restore());

// A recording stand-in for Vortex's extension context. This cannot prove the
// handlers work inside Vortex, but it does catch a hook that was dropped while
// wiring index.js, which no other test covers.
function makeContext() {
  const calls = {
    reducers: [],
    games: [],
    installers: [],
    migrations: [],
    settings: [],
    events: {},
    stateChanges: [],
    asyncHandlers: {},
    once: null,
  };

  const api = {
    store: { getState: () => ({ settings: {}, persistent: { profiles: {} } }) },
    getState() { return this.store.getState(); },
    events: { on: (name, handler) => { calls.events[name] = handler; } },
    onStateChange: (keyPath, handler) => calls.stateChanges.push({ keyPath, handler }),
    onAsync: (name, handler) => { calls.asyncHandlers[name] = handler; },
  };

  const context = {
    api,
    requireVersion: () => {},
    registerReducer: (...args) => calls.reducers.push(args),
    registerGame: (game) => calls.games.push(game),
    registerInstaller: (...args) => calls.installers.push(args),
    registerMigration: (migration) => calls.migrations.push(migration),
    registerSettings: (...args) => calls.settings.push(args),
    once: (handler) => { calls.once = handler; },
  };

  return { context, calls };
}

test('main registers the game, installer, migration, settings and reducer', () => {
  const { context, calls } = makeContext();

  assert.equal(main(context), true);

  assert.equal(calls.games.length, 1);
  assert.equal(calls.games[0].id, 'fallout76');
  assert.equal(calls.games[0].mergeMods, true);
  assert.equal(calls.games[0].queryModPath(), 'data');
  assert.deepEqual(calls.games[0].requiredFiles, ['Data']);
  assert.equal(typeof calls.games[0].executable, 'function');
  assert.equal(typeof calls.games[0].setup, 'function');

  assert.equal(calls.installers.length, 1);
  assert.equal(calls.installers[0][0], 'fallout76-installer');

  assert.equal(calls.migrations.length, 1);
  assert.equal(calls.settings.length, 1);
  assert.deepEqual(calls.reducers[0][0], ['settings', 'fallout76']);
});

test('once() subscribes to the events that keep the archive list fresh', () => {
  const { context, calls } = makeContext();
  main(context);

  assert.equal(typeof calls.once, 'function');
  calls.once();

  assert.equal(typeof calls.events['gamemode-activated'], 'function');
  assert.equal(typeof calls.events['profile-did-change'], 'function');
  assert.equal(typeof calls.asyncHandlers['did-deploy'], 'function');
  assert.equal(calls.stateChanges.length, 1);
  assert.deepEqual(calls.stateChanges[0].keyPath, ['persistent', 'profiles']);
});
