'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const { installAndRegisterArchives } = require(path.join(__dirname, '..', 'lib', 'installer.js'));
const { findDeployedFileConflicts, conflictMessage } =
  require(path.join(__dirname, '..', 'lib', 'mod-conflicts.js'));
const vortexApi = stub.modules['vortex-api'];

test.after(() => stub.restore());

test.beforeEach(() => {
  // The installer reads this through vortex-api; a test hands the manifest in on the api.
  vortexApi.util.getManifest = async (api) =>
    (api && api.manifest) || { version: 1, instance: 'test', files: [] };
});

function makeState(mods = {}) {
  return {
    settings: {
      fallout76: {},
      mods: { installPath: { fallout76: 'staging' } },
      gameMode: { discovered: { fallout76: {} } },
    },
    persistent: { mods: { fallout76: mods }, downloads: { files: {} } },
  };
}

function makeApi(state, manifest) {
  const notifications = [];
  return {
    store: { getState: () => state },
    manifest,
    notifications,
    sendNotification: (notification) => notifications.push(notification),
  };
}

function runInstall(state, files, api, details) {
  return installAndRegisterArchives(files, undefined, 'fallout76',
    undefined, undefined, false, 'C:/downloads/Mod-1-1.7z', details, api);
}

const MOD = {
  installationPath: 'mod1',
  attributes: { name: 'Other HUD' },
};

test('findDeployedFileConflicts maps a destination to the mod that deployed it', () => {
  const conflicts = findDeployedFileConflicts(
    [{ destination: 'interface/foo.swf' }],
    { files: [{ relPath: 'Interface\\Foo.SWF', source: 'mod1', time: 1 }] },
    { state: makeState({ mod1: MOD }), gameId: 'fallout76' });

  assert.deepEqual(conflicts, [{ file: 'interface/foo.swf', name: 'Other HUD' }]);
});

test('findDeployedFileConflicts ignores files of the version being replaced', () => {
  const conflicts = findDeployedFileConflicts(
    [{ destination: 'interface/foo.swf' }],
    { files: [{ relPath: 'interface/foo.swf', source: 'mod1', time: 1 }] },
    {
      state: makeState({ mod1: MOD }),
      gameId: 'fallout76',
      replacedInstallationPath: 'MOD1',
    });

  assert.deepEqual(conflicts, []);
});

test('findDeployedFileConflicts reports a file once and can leave the mod unnamed', () => {
  const conflicts = findDeployedFileConflicts(
    [{ destination: 'textures/a.dds' }, { destination: 'textures/a.dds' }],
    { files: [{ relPath: 'textures/a.dds', source: 'gone', time: 1 }] },
    { state: makeState(), gameId: 'fallout76' });

  assert.deepEqual(conflicts, [{ file: 'textures/a.dds', name: undefined }]);
});

test('a plain mod whose file is already deployed warns and still installs', async () => {
  const state = makeState({ mod1: MOD });
  const api = makeApi(state, {
    files: [{ relPath: 'interface/foo.swf', source: 'mod1', time: 1 }],
  });

  const result = await runInstall(state, ['interface/foo.swf'], api);

  assert.deepEqual(result.instructions.filter((instruction) => instruction.type === 'copy'),
    [{ type: 'copy', source: 'interface/foo.swf', destination: 'interface/foo.swf' }]);
  assert.equal(api.notifications.length, 1);
  const [notification] = api.notifications;
  assert.equal(notification.type, 'warning');
  assert.equal(notification.id, 'fallout76-mod-file-conflicts');
  assert.match(notification.message, /interface\/foo\.swf is already provided by "Other HUD"/);
  assert.match(notification.message, /load order decides which mod wins/);
});

test('an update does not warn about the files of the version it replaces', async () => {
  const state = makeState({ mod1: { installationPath: 'mod1' } });
  const api = makeApi(state, {
    files: [{ relPath: 'interface/foo.swf', source: 'mod1', time: 1 }],
  });

  const result = await runInstall(state, ['interface/foo.swf'], api,
    { previousStagingFolder: path.join('staging', 'mod1') });

  assert.equal(api.notifications.length, 0);
  assert.equal(result.instructions.filter((instruction) => instruction.type === 'copy').length, 1);
});

test('an unreadable deployment manifest does not fail the install', async () => {
  vortexApi.util.getManifest = async () => { throw new Error('damaged manifest'); };
  const state = makeState();
  const api = makeApi(state);

  const result = await runInstall(state, ['interface/foo.swf'], api);

  assert.equal(api.notifications.length, 0);
  assert.equal(result.instructions.filter((instruction) => instruction.type === 'copy').length, 1);
});

test('a root DLL mod is checked by its own refusal, not the plain-file warning', async () => {
  const state = makeState({ mod1: { installationPath: 'mod1' } });
  const api = makeApi(state, {
    files: [{ relPath: 'xscal.ini', source: 'mod1', time: 1 }],
  });

  await runInstall(state, ['dxgi.dll', 'xscal.ini'], api);

  assert.equal(api.notifications.length, 0);
});

test('the conflict message lists every file it found', () => {
  const message = conflictMessage([
    { file: 'interface/foo.swf', name: 'Other HUD' },
    { file: 'textures/a.dds', name: undefined },
  ]);

  assert.match(message, /interface\/foo\.swf is already provided by "Other HUD"\./);
  assert.match(message, /textures\/a\.dds is already provided by another mod\./);
  assert.match(message, /Add a load-order rule if this mod should win\./);

  const many = conflictMessage(Array.from({ length: 7 }, (_, index) => ({
    file: `textures/${index}.dds`,
    name: 'Other Mod',
  })));
  assert.match(many, /2 more file\(s\) also conflict\./);
  assert.doesNotMatch(many, /textures\/5\.dds/);
});
