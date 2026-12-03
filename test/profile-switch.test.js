'use strict';

// Drives the profile-did-change handler that index.js registers, using the argument
// Vortex actually emits: the new active profile id, or undefined.
//
// This exists because a wrong event name or a wrong argument would make the
// profile-switch refresh silently do nothing, and the wiring test only checks that
// something was registered.

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');
const { makeContext } = require('./helpers/context');

const stub = install();
const { default: main } = require(path.join(__dirname, '..', 'index.js'));

let tempRoot;

test.before(() => {
  tempRoot = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-profile-'));
  stub.modules['vortex-api'].util.getVortexPath = () => tempRoot;
});

test.after(() => {
  stub.restore();
  nodeFs.rmSync(tempRoot, { recursive: true, force: true });
});

const iniPath = () => path.join(tempRoot, 'My Games', 'Fallout 76', 'Fallout76Custom.ini');
// Only a rewrite creates the backup, so its presence proves updateArchiveList ran.
const backupPath = () => `${iniPath()}.bak`;

const PROFILES = {
  fo76: { id: 'fo76', gameId: 'fallout76', modState: { m1: { enabled: true } } },
  skyrim: { id: 'skyrim', gameId: 'skyrimse', modState: {} },
};

const STATE = {
  settings: {
    fallout76: { removeDisabledArchives: true },
    gameMode: { discovered: { fallout76: { path: 'C:/Games/Fallout76' } } },
    profiles: { activeProfileId: 'fo76' },
  },
  persistent: {
    mods: { fallout76: { m1: { attributes: { ba2archives: ['M1.ba2'] } } } },
    profiles: PROFILES,
  },
};

/** Registers the extension and returns its profile-did-change handler. */
function profileHandler() {
  const { context, calls } = makeContext({ state: STATE });
  main(context);
  calls.once();
  return calls.events['profile-did-change'];
}

test('the active Fallout 76 profile id triggers a rewrite', async () => {
  await profileHandler()(PROFILES.fo76.id);

  assert.equal(nodeFs.existsSync(iniPath()), true, 'the INI is created when missing');
  assert.equal(nodeFs.existsSync(backupPath()), true, 'a rewrite ran and backed the INI up');
});

test('an undefined profile id is the documented "no profile" case, not a rewrite', async () => {
  nodeFs.rmSync(path.dirname(iniPath()), { recursive: true, force: true });

  // Vortex emits undefined when the last profile is deleted or a switch is cancelled.
  assert.equal(await profileHandler()(undefined), undefined);

  assert.equal(nodeFs.existsSync(iniPath()), false);
});

test('another game\'s profile is ignored', async () => {
  nodeFs.rmSync(path.dirname(iniPath()), { recursive: true, force: true });

  assert.equal(await profileHandler()(PROFILES.skyrim.id), undefined);

  assert.equal(nodeFs.existsSync(iniPath()), false);
});
