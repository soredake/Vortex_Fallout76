'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const { installAndRegisterArchives } = require(path.join(__dirname, '..', 'lib', 'installer.js'));
const { isRootDll, conflictMessage } = require(path.join(__dirname, '..', 'lib', 'root-mod.js'));
test.after(() => stub.restore());

let tempRoot;
let gamePath;
let extractPath;
let stagingRoot;

test.beforeEach(() => {
  tempRoot = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-root-mod-'));
  stub.modules['vortex-api'].util.getVortexPath = () => tempRoot;
  gamePath = path.join(tempRoot, 'game');
  extractPath = path.join(tempRoot, 'extract');
  stagingRoot = path.join(tempRoot, 'staging');
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
  nodeFs.mkdirSync(extractPath, { recursive: true });
});

test.afterEach(() => {
  nodeFs.rmSync(tempRoot, { recursive: true, force: true });
});

// A minimal but readable GNRL archive (header only, no files). The .ba2 fixtures are
// real archives so the "unreadable archive" warning stays out of tests that are
// about something else.
function writeEmptyArchive(file) {
  const header = Buffer.alloc(24);
  header.write('BTDX', 0, 'latin1');
  header.writeUInt32LE(1, 4);
  header.write('GNRL', 8, 'latin1');
  header.writeUInt32LE(0, 12);
  header.writeBigUInt64LE(24n, 16);
  nodeFs.writeFileSync(file, header);
}

function seedExtract(files) {
  for (const file of files) {
    const target = path.join(extractPath, file);
    nodeFs.mkdirSync(path.dirname(target), { recursive: true });
    if (path.extname(file).toLowerCase() === '.ba2') writeEmptyArchive(target);
    else nodeFs.writeFileSync(target, 'x');
  }
}

function seedGameFile(file) {
  const target = path.join(gamePath, file);
  nodeFs.mkdirSync(path.dirname(target), { recursive: true });
  nodeFs.writeFileSync(target, 'deployed by another mod');
}

function makeState(mods = {}) {
  return {
    settings: {
      fallout76: {},
      mods: { installPath: { fallout76: stagingRoot } },
      gameMode: { discovered: { fallout76: { path: gamePath } } },
    },
    persistent: { mods: { fallout76: mods }, downloads: { files: {} } },
  };
}

function makeApi(state) {
  const notifications = [];
  return {
    store: { getState: () => state },
    notifications,
    sendNotification: (notification) => notifications.push(notification),
  };
}

function runInstall(state, files, { details, api } = {}) {
  seedExtract(files);
  return installAndRegisterArchives(files, extractPath, 'fallout76',
    undefined, undefined, false, 'C:/downloads/Mod-1-1.7z', details, api || makeApi(state));
}

function attributes(instructions) {
  return instructions.filter((instruction) => instruction.type !== 'copy');
}

test('isRootDll only matches DLLs directly in the game folder', () => {
  assert.equal(isRootDll('dxgi.dll'), true);
  assert.equal(isRootDll('DXGI.DLL'), true);
  assert.equal(isRootDll('Data/dxgi.dll'), false);
  assert.equal(isRootDll('F4SE/Plugins/foo.dll'), false);
  assert.equal(isRootDll('xscal.ini'), false);
});

test('a mod with a root DLL deploys to the game folder', async () => {
  const state = makeState();

  const result = await runInstall(state, ['dxgi.dll', 'xscal.ini']);

  assert.deepEqual(attributes(result.instructions), [
    { type: 'setmodtype', value: 'fallout76-root' },
    { type: 'attribute', key: 'rootDlls', value: ['dxgi.dll'] },
  ]);
  // The files keep their root-relative names: the mod type decides the destination.
  assert.deepEqual(result.instructions.filter((instruction) => instruction.type === 'copy'),
    [
      { type: 'copy', source: 'dxgi.dll', destination: 'dxgi.dll' },
      { type: 'copy', source: 'xscal.ini', destination: 'xscal.ini' },
    ]);
});

test('a root DLL inside a wrapper folder is still a root DLL', async () => {
  const state = makeState();

  const result = await runInstall(state, ['XSCAL/dxgi.dll', 'XSCAL/xscal.ini']);

  assert.deepEqual(result.instructions.filter((instruction) => instruction.type === 'copy'),
    [
      { type: 'copy', source: 'XSCAL/dxgi.dll', destination: 'dxgi.dll' },
      { type: 'copy', source: 'XSCAL/xscal.ini', destination: 'xscal.ini' },
    ]);
  assert.equal(attributes(result.instructions)[0].type, 'setmodtype');
});

test('a DLL under Data/ is an ordinary mod file', async () => {
  const state = makeState();

  const result = await runInstall(state, ['F4SE/Plugins/fo76.dll']);

  assert.deepEqual(attributes(result.instructions), []);
  assert.deepEqual(result.instructions[0],
    { type: 'copy', source: 'F4SE/Plugins/fo76.dll', destination: 'F4SE/Plugins/fo76.dll' });
});

test('an install that would overwrite another mod DLL is refused', async () => {
  seedGameFile('dxgi.dll');
  const state = makeState({
    mod1: {
      installationPath: 'mod1',
      attributes: { name: 'XSCAL', rootDlls: ['dxgi.dll'] },
    },
  });
  const api = makeApi(state);

  await assert.rejects(runInstall(state, ['dxgi.dll', 'xscal.ini'], { api }), (err) => {
    assert.equal(err.constructor.name, 'UserCanceled');
    return true;
  });

  assert.equal(api.notifications.length, 1);
  const [notification] = api.notifications;
  assert.equal(notification.type, 'error');
  assert.match(notification.message, /dxgi\.dll is already installed by "XSCAL"/);
  assert.match(notification.message, /Disable the other mod and deploy/);
});

test('a conflict with a DLL no mod records is still refused, without a name', async () => {
  seedGameFile('dxgi.dll');
  const api = makeApi(makeState());

  await assert.rejects(runInstall(makeState(), ['dxgi.dll'], { api }),
    (err) => err.constructor.name === 'UserCanceled');

  assert.match(api.notifications[0].message, /dxgi\.dll is already in the game folder/);
});

test('the DLL of the version being replaced is not a conflict by itself', async () => {
  const state = makeState({
    mod1: {
      installationPath: 'mod1',
      attributes: { name: 'Old XSCAL', rootDlls: ['dxgi.dll'] },
    },
  });

  // The replace flow removes the old mod (and its file) before installing, so an
  // existing file would belong to something else; the replaced mod is not blamed.
  const result = await runInstall(state, ['dxgi.dll'], {
    details: { previousStagingFolder: path.join(stagingRoot, 'mod1') },
  });

  assert.equal(attributes(result.instructions)[0].type, 'setmodtype');
});

test('another mod DLL is reported even while replacing a different mod', async () => {
  seedGameFile('dxgi.dll');
  const state = makeState({
    mod1: { installationPath: 'mod1', attributes: { name: 'Old Mod' } },
    mod2: { installationPath: 'mod2', attributes: { name: 'ZFE', rootDlls: ['dxgi.dll'] } },
  });
  const api = makeApi(state);

  await assert.rejects(runInstall(state, ['dxgi.dll'], {
    api,
    details: { previousStagingFolder: path.join(stagingRoot, 'mod1') },
  }), (err) => err.constructor.name === 'UserCanceled');

  assert.match(api.notifications[0].message, /installed by "ZFE"/);
});

test('a DLL mod that also ships an archive warns instead of listing it', async () => {
  const state = makeState();
  const api = makeApi(state);

  // Two top-level folders, so the archive keeps its path rather than being flattened.
  const result = await runInstall(state, ['dxgi.dll', 'xscal.ini', 'Docs/readme.txt', 'Sub/Other.ba2'],
    { api });

  // The game-folder type deploys everything next to the executable, where the game
  // loads no archives, so an sResourceArchive2List entry would point at a file it never
  // opens. The archive is neither listed nor moved into Data/.
  assert.deepEqual(attributes(result.instructions), [
    { type: 'setmodtype', value: 'fallout76-root' },
    { type: 'attribute', key: 'rootDlls', value: ['dxgi.dll'] },
  ]);
  assert.deepEqual(result.instructions.filter((instruction) => instruction.type === 'copy')
    .map((copy) => copy.destination),
  ['dxgi.dll', 'xscal.ini', 'Docs/readme.txt', 'Sub/Other.ba2']);

  assert.equal(api.notifications.length, 1);
  assert.equal(api.notifications[0].id, 'fallout76-ba2-game-folder');
  assert.match(api.notifications[0].message, /Sub\\Other\.ba2/);
});

test('a mod without a root DLL is never refused and asks for nothing', async () => {
  seedGameFile('dxgi.dll');
  const state = makeState();
  const api = makeApi(state);

  const result = await runInstall(state, ['mod.ba2', 'readme.txt'], { api });

  assert.equal(api.notifications.length, 0);
  assert.deepEqual(attributes(result.instructions),
    [{ type: 'attribute', key: 'ba2archives', value: ['mod.ba2'] }]);
});

test('without a discovered game path the install cannot check and proceeds', async () => {
  const state = makeState();
  state.settings.gameMode.discovered.fallout76.path = undefined;

  const result = await runInstall(state, ['dxgi.dll']);

  assert.equal(attributes(result.instructions)[0].type, 'setmodtype');
});

test('the conflict message lists every file it found', () => {
  const message = conflictMessage([
    { dll: 'dxgi.dll', name: 'XSCAL' },
    { dll: 'd3d11.dll', name: undefined },
  ]);

  assert.match(message, /dxgi\.dll is already installed by "XSCAL"\./);
  assert.match(message, /d3d11\.dll is already in the game folder\./);
  assert.match(message, /then install this mod again/);
});
