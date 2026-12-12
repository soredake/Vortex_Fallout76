'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const { installAndRegisterArchives } = require(path.join(__dirname, '..', 'lib', 'installer.js'));
const {
  findDeployedFileConflicts,
  findArchiveFileConflicts,
  findArchiveOverlaps,
  conflictMessage,
  archiveConflictMessage,
} = require(path.join(__dirname, '..', 'lib', 'mod-conflicts.js'));
const { writeGnrlArchive } = require('./helpers/ba2-fixture');
const vortexApi = stub.modules['vortex-api'];

test.after(() => stub.restore());

test.beforeEach(() => {
  // The installer reads this through vortex-api; a test hands the manifest in on the api.
  vortexApi.util.getManifest = async (api) =>
    (api && api.manifest) || { version: 1, instance: 'test', files: [] };
});

function makeState(mods = {}, gamePath) {
  return {
    settings: {
      fallout76: {},
      mods: { installPath: { fallout76: 'staging' } },
      gameMode: {
        discovered: { fallout76: gamePath === undefined ? {} : { path: gamePath } },
      },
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

function runInstall(state, files, api, details, extractPath) {
  return installAndRegisterArchives(files, extractPath, 'fallout76',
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

test('a plain mod whose file is already deployed refuses the install', async () => {
  const state = makeState({ mod1: MOD });
  const api = makeApi(state, {
    files: [{ relPath: 'interface/foo.swf', source: 'mod1', time: 1 }],
  });

  await assert.rejects(runInstall(state, ['interface/foo.swf'], api),
    (err) => err.constructor.name === 'UserCanceled');

  assert.equal(api.notifications.length, 1);
  const [notification] = api.notifications;
  assert.equal(notification.type, 'error');
  assert.equal(notification.title, 'Mod not installed');
  assert.equal(notification.id, 'fallout76-mod-file-conflicts');
  assert.match(notification.message, /interface\/foo\.swf is already provided by "Other HUD"/);
  assert.match(notification.message, /Disable the other mod and deploy/);
});

test('an update does not refuse over the files of the version it replaces', async () => {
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

test('a root DLL mod is checked by its own refusal, not the plain-file refusal', async () => {
  const state = makeState({ mod1: { installationPath: 'mod1' } });
  const api = makeApi(state, {
    files: [{ relPath: 'xscal.ini', source: 'mod1', time: 1 }],
  });

  await runInstall(state, ['dxgi.dll', 'xscal.ini'], api);

  assert.equal(api.notifications.length, 0);
});

test('findArchiveFileConflicts sees an SWF inside another deployed archive', () => {
  const conflicts = findArchiveFileConflicts(
    [],
    { files: [{ relPath: 'Other.ba2', source: 'mod1', time: 1 }] },
    [{ archive: 'Mine.ba2', entries: ['interface/foo.swf'] }],
    [{ archive: 'Other.ba2', source: 'mod1', entries: ['Interface\\Foo.SWF'] }],
    { state: makeState({ mod1: MOD }), gameId: 'fallout76' });

  assert.deepEqual(conflicts, [{
    file: 'interface/foo.swf',
    archive: 'Mine.ba2',
    name: 'Other HUD',
    otherArchive: 'Other.ba2',
  }]);
});

test('findArchiveFileConflicts matches a packed SWF against a loose deployed one', () => {
  const conflicts = findArchiveFileConflicts(
    [],
    { files: [{ relPath: 'interface/foo.swf', source: 'mod1', time: 1 }] },
    [{ archive: 'Mine.ba2', entries: ['interface/foo.swf'] }],
    [],
    { state: makeState({ mod1: MOD }), gameId: 'fallout76' });

  assert.deepEqual(conflicts, [{
    file: 'interface/foo.swf',
    archive: 'Mine.ba2',
    name: 'Other HUD',
    otherArchive: undefined,
  }]);
});

test('findArchiveFileConflicts matches a loose SWF against a packed deployed one', () => {
  const conflicts = findArchiveFileConflicts(
    [{ destination: 'interface/foo.swf' }],
    { files: [{ relPath: 'Other.ba2', source: 'mod1', time: 1 }] },
    [],
    [{ archive: 'Other.ba2', source: 'mod1', entries: ['interface/foo.swf'] }],
    { state: makeState({ mod1: MOD }), gameId: 'fallout76' });

  assert.deepEqual(conflicts, [{
    file: 'interface/foo.swf',
    archive: undefined,
    name: 'Other HUD',
    otherArchive: 'Other.ba2',
  }]);
});

test('an SWF packed in a new .ba2 is refused when another deployed archive has it', async () => {
  const temp = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-swf-conflict-'));
  try {
    const gamePath = path.join(temp, 'game');
    const extractPath = path.join(temp, 'extract');
    writeGnrlArchive(path.join(gamePath, 'Data', 'Other.ba2'),
      [{ path: 'interface/foo.swf', data: Buffer.from('other') }]);
    writeGnrlArchive(path.join(extractPath, 'Mine.ba2'),
      [{ path: 'interface/foo.swf', data: Buffer.from('mine') }]);

    const state = makeState({ mod1: MOD }, gamePath);
    const api = makeApi(state, {
      files: [{ relPath: 'Other.ba2', source: 'mod1', time: 1 }],
    });

    await assert.rejects(
      runInstall(state, ['Mine.ba2'], api, undefined, extractPath),
      (err) => err.constructor.name === 'UserCanceled');

    assert.equal(api.notifications.length, 1);
    const [notification] = api.notifications;
    assert.equal(notification.type, 'error');
    assert.equal(notification.id, 'fallout76-swf-conflicts');
    assert.match(notification.message, /interface\/foo\.swf \(in Mine\.ba2\)/);
    assert.match(notification.message, /already provided by "Other HUD" in Other\.ba2/);
    assert.match(notification.message, /Two mods cannot provide the same SWF/);
  } finally {
    nodeFs.rmSync(temp, { recursive: true, force: true });
  }
});

test('an archive whose SWF does not collide is installed', async () => {
  const temp = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-swf-clear-'));
  try {
    const gamePath = path.join(temp, 'game');
    const extractPath = path.join(temp, 'extract');
    writeGnrlArchive(path.join(gamePath, 'Data', 'Other.ba2'),
      [{ path: 'interface/other.swf', data: Buffer.from('other') }]);
    writeGnrlArchive(path.join(extractPath, 'Mine.ba2'),
      [{ path: 'interface/foo.swf', data: Buffer.from('mine') }]);

    const state = makeState({ mod1: MOD }, gamePath);
    const api = makeApi(state, {
      files: [{ relPath: 'Other.ba2', source: 'mod1', time: 1 }],
    });

    await runInstall(state, ['Mine.ba2'], api, undefined, extractPath);

    assert.equal(api.notifications.length, 0);
  } finally {
    nodeFs.rmSync(temp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Text Chat and HUD Mod Loader share interface/hudmenu.swf
// ---------------------------------------------------------------------------

const TEXT_CHAT = {
  installationPath: 'textchat',
  attributes: { name: 'Text Chat', modId: 151, ba2archives: ['ChatMod.ba2'] },
};
const HUD_LOADER = {
  installationPath: 'hudloader',
  attributes: { name: 'HUD Mod Loader', modId: 3144, ba2archives: ['HUDModLoader.ba2'] },
};

test('findArchiveFileConflicts lets Text Chat and HUD Mod Loader both ship hudmenu.swf', () => {
  // Text Chat's HUDMenu replacement loads HUD Mod Loader, so the pair works with
  // either copy in Data/; it is the one SWF they are meant to share.
  const conflicts = findArchiveFileConflicts(
    [],
    { files: [{ relPath: 'HUDModLoader.ba2', source: 'hudloader', time: 1 }] },
    [{ archive: 'ChatMod.ba2', entries: ['interface/hudmenu.swf', 'interface/TextChat.swf'] }],
    [{
      archive: 'HUDModLoader.ba2',
      source: 'hudloader',
      entries: ['interface/hudmenu.swf', 'interface/hudmodloader.swf'],
    }],
    { state: makeState({ hudloader: HUD_LOADER }), gameId: 'fallout76' });

  assert.deepEqual(conflicts, []);
});

test('findArchiveFileConflicts lets HUD Mod Loader ship hudmenu.swf over Text Chat', () => {
  // The same install in the other direction: HUD Mod Loader is installed second.
  const conflicts = findArchiveFileConflicts(
    [],
    { files: [{ relPath: 'ChatMod.ba2', source: 'textchat', time: 1 }] },
    [{ archive: 'HUDModLoader.ba2', entries: ['interface/hudmenu.swf'] }],
    [{ archive: 'ChatMod.ba2', source: 'textchat', entries: ['interface/hudmenu.swf'] }],
    { state: makeState({ textchat: TEXT_CHAT }), gameId: 'fallout76' });

  assert.deepEqual(conflicts, []);
});

test('findArchiveFileConflicts still refuses hudmenu.swf against a third HUD mod', () => {
  // Only this pair coexists: any other mod shipping hudmenu.swf replaces the same
  // menu, and one of the two silently stops working.
  const conflicts = findArchiveFileConflicts(
    [],
    { files: [{ relPath: 'Other.ba2', source: 'mod1', time: 1 }] },
    [{ archive: 'ChatMod.ba2', entries: ['interface/hudmenu.swf'] }],
    [{ archive: 'Other.ba2', source: 'mod1', entries: ['interface/hudmenu.swf'] }],
    { state: makeState({ mod1: MOD }), gameId: 'fallout76' });

  assert.deepEqual(conflicts, [{
    file: 'interface/hudmenu.swf',
    archive: 'ChatMod.ba2',
    name: 'Other HUD',
    otherArchive: 'Other.ba2',
  }]);
});

test('findArchiveFileConflicts still reports other SWFs the pair has in common', () => {
  const conflicts = findArchiveFileConflicts(
    [],
    { files: [{ relPath: 'HUDModLoader.ba2', source: 'hudloader', time: 1 }] },
    [{ archive: 'ChatMod.ba2', entries: ['interface/hudmenu.swf', 'interface/shared.swf'] }],
    [{ archive: 'HUDModLoader.ba2', source: 'hudloader', entries: ['interface/shared.swf'] }],
    { state: makeState({ hudloader: HUD_LOADER }), gameId: 'fallout76' });

  assert.deepEqual(conflicts.map((conflict) => conflict.file), ['interface/shared.swf']);
});

test('installing Text Chat over a deployed HUD Mod Loader is not refused', async () => {
  const temp = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-hudmenu-pair-'));
  try {
    const gamePath = path.join(temp, 'game');
    const extractPath = path.join(temp, 'extract');
    writeGnrlArchive(path.join(gamePath, 'Data', 'HUDModLoader.ba2'),
      [{ path: 'interface/hudmenu.swf', data: Buffer.from('loader menu') }]);
    writeGnrlArchive(path.join(extractPath, 'ChatMod.ba2'), [
      { path: 'interface/hudmenu.swf', data: Buffer.from('chat menu') },
      { path: 'interface/TextChat.swf', data: Buffer.from('chat') },
    ]);

    const state = makeState({ hudloader: HUD_LOADER }, gamePath);
    const api = makeApi(state, {
      files: [{ relPath: 'HUDModLoader.ba2', source: 'hudloader', time: 1 }],
    });

    await runInstall(state, ['ChatMod.ba2'], api, undefined, extractPath);

    assert.deepEqual(api.notifications, []);
  } finally {
    nodeFs.rmSync(temp, { recursive: true, force: true });
  }
});

test('installing HUD Mod Loader over a deployed Text Chat is not refused', async () => {
  const temp = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-hudmenu-pair-rev-'));
  try {
    const gamePath = path.join(temp, 'game');
    const extractPath = path.join(temp, 'extract');
    writeGnrlArchive(path.join(gamePath, 'Data', 'ChatMod.ba2'),
      [{ path: 'interface/hudmenu.swf', data: Buffer.from('chat menu') }]);
    writeGnrlArchive(path.join(extractPath, 'HUDModLoader.ba2'), [
      { path: 'interface/hudmenu.swf', data: Buffer.from('loader menu') },
      { path: 'interface/hudmodloader.swf', data: Buffer.from('loader') },
    ]);

    const state = makeState({ textchat: TEXT_CHAT }, gamePath);
    const api = makeApi(state, {
      files: [{ relPath: 'ChatMod.ba2', source: 'textchat', time: 1 }],
    });

    await runInstall(state, ['HUDModLoader.ba2'], api, undefined, extractPath);

    assert.deepEqual(api.notifications, []);
  } finally {
    nodeFs.rmSync(temp, { recursive: true, force: true });
  }
});

test('installing Text Chat over a third HUD mod is still refused', async () => {
  const temp = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-hudmenu-third-'));
  try {
    const gamePath = path.join(temp, 'game');
    const extractPath = path.join(temp, 'extract');
    writeGnrlArchive(path.join(gamePath, 'Data', 'Other.ba2'),
      [{ path: 'interface/hudmenu.swf', data: Buffer.from('other menu') }]);
    writeGnrlArchive(path.join(extractPath, 'ChatMod.ba2'),
      [{ path: 'interface/hudmenu.swf', data: Buffer.from('chat menu') }]);

    const state = makeState({ mod1: MOD }, gamePath);
    const api = makeApi(state, {
      files: [{ relPath: 'Other.ba2', source: 'mod1', time: 1 }],
    });

    await assert.rejects(
      runInstall(state, ['ChatMod.ba2'], api, undefined, extractPath),
      (err) => err.constructor.name === 'UserCanceled');

    assert.equal(api.notifications[0].id, 'fallout76-swf-conflicts');
  } finally {
    nodeFs.rmSync(temp, { recursive: true, force: true });
  }
});

test('findArchiveOverlaps reports a member two archives share', () => {
  const overlaps = findArchiveOverlaps(
    [{ archive: 'Mine.ba2', entries: ['textures/a.dds', 'meshes/b.nif'] }],
    [{ archive: 'Other.ba2', source: 'other', entries: ['textures\\A.dds', 'textures/c.dds'] }]);

  assert.deepEqual(overlaps, [
    { file: 'textures/a.dds', archive: 'Mine.ba2', otherArchive: 'Other.ba2' },
  ]);
});

test('findArchiveOverlaps reports nothing for archives that do not overlap', () => {
  assert.deepEqual(findArchiveOverlaps(
    [{ archive: 'Mine.ba2', entries: ['textures/a.dds'] }],
    [{ archive: 'Other.ba2', entries: ['textures/b.dds'] }]), []);
});

test('archiveConflictMessage names the archives and the mod', () => {
  const message = archiveConflictMessage([
    { file: 'interface/foo.swf', archive: 'Mine.ba2', name: 'Other HUD', otherArchive: 'Other.ba2' },
    { file: 'interface/bar.swf', archive: undefined, name: undefined, otherArchive: undefined },
  ]);

  assert.match(message, /interface\/foo\.swf \(in Mine\.ba2\) is already provided by "Other HUD" in Other\.ba2\./);
  assert.match(message, /interface\/bar\.swf is already provided by another mod\./);
  assert.match(message, /Disable the other mod and deploy/);
});

test('the conflict message lists every file it found', () => {
  const message = conflictMessage([
    { file: 'interface/foo.swf', name: 'Other HUD' },
    { file: 'textures/a.dds', name: undefined },
  ]);

  assert.match(message, /interface\/foo\.swf is already provided by "Other HUD"\./);
  assert.match(message, /textures\/a\.dds is already provided by another mod\./);
  assert.match(message, /Two mods cannot provide the same file\./);
  assert.match(message, /Disable the other mod and deploy/);

  const many = conflictMessage(Array.from({ length: 7 }, (_, index) => ({
    file: `textures/${index}.dds`,
    name: 'Other Mod',
  })));
  assert.match(many, /2 more file\(s\) also conflict\./);
  assert.doesNotMatch(many, /textures\/5\.dds/);
});
