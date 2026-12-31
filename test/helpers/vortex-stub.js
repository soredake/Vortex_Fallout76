'use strict';

// Vortex-only modules (vortex-api, react, winapi-bindings, ...) exist only inside
// Vortex's Electron runtime, and this repository has no node_modules at all, so
// requiring extension code in plain Node has to be redirected to stand-ins.
//
// Every test goes through this helper instead of declaring its own stubs: the
// stubs are part of the test setup, and a duplicated copy silently drifts.
//
// `stub.modules` is live, so a test can change behavior between cases (winapi
// registry results, the Documents path, ...) even after the module under test was
// required.

const Module = require('node:module');
const nodeFs = require('node:fs');
const nodeFsPromises = require('node:fs/promises');

/** Vortex's util.getSafe: walk `keys`, return `fallback` when any step is missing. */
function getSafe(source, keys, fallback) {
  let cursor = source;
  for (const key of keys) {
    if (cursor === undefined || cursor === null
      || !Object.prototype.hasOwnProperty.call(cursor, key)) {
      return fallback;
    }
    cursor = cursor[key];
  }
  return cursor === undefined ? fallback : cursor;
}

/** Vortex's util.setSafe: copy the object along `keys` and set the leaf. */
function setSafe(state, keys, value) {
  if (keys.length === 0) return value;
  const [head, ...rest] = keys;
  const base = (state && typeof state === 'object') ? state : {};
  return { ...base, [head]: setSafe(base[head], rest, value) };
}

// Just enough of semver for the migration version gate.
function compareVersions(a, b) {
  const left = String(a).split('.').map((part) => parseInt(part, 10) || 0);
  const right = String(b).split('.').map((part) => parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function createStubModules() {
  return {
    'vortex-api': {
      actions: {
        setModAttribute: (gameId, modId, key, value) =>
          ({ type: 'SET_MOD_ATTRIBUTE', gameId, modId, key, value }),
        // Vortex names the payload field `type`; `modType` keeps the action type and
        // the payload apart in assertions.
        setModType: (gameId, modId, modType) =>
          ({ type: 'SET_MOD_TYPE', gameId, modId, modType }),
      },
      fs: {
        // Vortex promisifies bluebird-style: the *Async names are what extension
        // code calls.
        statSync: nodeFs.statSync,
        ensureDirAsync: (dir) => nodeFsPromises.mkdir(dir, { recursive: true }),
        statAsync: (target) => nodeFsPromises.stat(target),
        writeFileAsync: (target, data) => nodeFsPromises.writeFile(target, data),
        readFileAsync: (target, encoding) => nodeFsPromises.readFile(target, encoding),
        copyAsync: (source, target) => nodeFsPromises.copyFile(source, target),
        renameAsync: (source, target) => nodeFsPromises.rename(source, target),
        removeAsync: (target) => nodeFsPromises.rm(target, { force: true }),
        readdirAsync: (target, options) => nodeFsPromises.readdir(target, options),
        linkAsync: (source, target) => nodeFsPromises.link(source, target),
        lstatAsync: (target) => nodeFsPromises.lstat(target),
      },
      util: {
        getSafe,
        setSafe,
        // Thrown by installers that refuse an install for a reason the user has
        // already been told about; Vortex does not show an error report for it.
        UserCanceled: class UserCanceled extends Error {},
        // Tests that touch the INI override this with a temporary directory.
        getVortexPath: () => 'documents',
        // The deployment manifest a game type has; tests that check plain-mod
        // conflicts replace this with one that lists deployed files.
        getManifest: async () => ({ version: 1, instance: 'test', files: [] }),
        walk: async () => {},
        GameStoreHelper: {
          findByAppId: async () => { throw new Error('game not found in a store'); },
        },
      },
      selectors: {
        activeProfileId: () => undefined,
        activeGameId: () => undefined,
        installPath: () => '',
        // Staging root of a game; tests put it in state.settings.mods.installPath.
        installPathForGame: (state, gameId) =>
          getSafe(state, ['settings', 'mods', 'installPath', gameId], undefined),
      },
      log: () => {},
      Toggle: () => null,
    },
    'react': { createElement: () => null },
    'react-redux': { connect: () => () => null },
    'winapi-bindings': { RegGetValue: () => undefined },
    'semver': { gte: (a, b) => compareVersions(a, b) >= 0 },
    'vortex-parse-ini': {
      default: class {
        async read() { return { data: {} }; }
        async write() {}
      },
      WinapiFormat: class {},
    },
  };
}

/**
 * Installs the stubs for the current file and returns a handle:
 *
 *   const stub = install({ 'semver': { gte: () => false } });
 *   const { migrate200 } = require('../lib/migration');
 *   test.after(() => stub.restore());
 *
 * Overrides replace a whole module, so provide a complete object.
 */
function install(overrides = {}) {
  const modules = { ...createStubModules(), ...overrides };
  const originalLoad = Module._load;

  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(modules, request)) return modules[request];
    return originalLoad.call(this, request, parent, isMain);
  };

  return {
    modules,
    restore() {
      Module._load = originalLoad;
    },
  };
}

module.exports = { install, createStubModules };
