'use strict';

// A recording stand-in for Vortex's extension context. `index.js` is wiring, so the
// only things worth testing about it are which hooks it registers and what those
// hooks do when called.
//
// Both wiring tests use this instead of building their own context, so a hook added
// to one of them cannot drift from what the other sees. `calls.once` holds the
// startup handler; tests call it explicitly, because nothing runs at registration.

function makeContext({ state } = {}) {
  const calls = {
    reducers: [],
    games: [],
    installers: [],
    modTypes: [],
    migrations: [],
    settings: [],
    events: {},
    stateChanges: [],
    asyncHandlers: {},
    once: undefined,
  };

  const currentState = state || { settings: {}, persistent: { profiles: {} } };

  const api = {
    store: { getState: () => currentState },
    getState: () => currentState,
    events: { on: (name, handler) => { calls.events[name] = handler; } },
    onStateChange: (keyPath, handler) => calls.stateChanges.push({ keyPath, handler }),
    onAsync: (name, handler) => { calls.asyncHandlers[name] = handler; },
    sendNotification: () => {},
  };

  const context = {
    api,
    requireVersion: () => {},
    registerReducer: (...args) => calls.reducers.push(args),
    registerGame: (game) => calls.games.push(game),
    registerInstaller: (...args) => calls.installers.push(args),
    registerModType: (...args) => calls.modTypes.push(args),
    registerMigration: (migration) => calls.migrations.push(migration),
    registerSettings: (...args) => calls.settings.push(args),
    once: (handler) => { calls.once = handler; },
  };

  return { context, calls };
}

module.exports = { makeContext };
