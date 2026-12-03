'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const { classifyInstall, installAndRegisterArchives } =
  require(path.join(__dirname, '..', 'lib', 'installer.js'));
const { keepIniFilesBeforeRemoval, rescuePath } =
  require(path.join(__dirname, '..', 'lib', 'ini-rescue.js'));
test.after(() => stub.restore());

let tempRoot;
let gamePath;
let extractPath;

test.beforeEach(() => {
  tempRoot = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-mod-ini-'));
  // Both the INI folder and the rescue folder resolve through this path.
  stub.modules['vortex-api'].util.getVortexPath = () => tempRoot;
  gamePath = path.join(tempRoot, 'game');
  extractPath = path.join(tempRoot, 'extract');
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
  nodeFs.mkdirSync(extractPath, { recursive: true });
});

test.afterEach(() => {
  nodeFs.rmSync(tempRoot, { recursive: true, force: true });
});

// The archive's own files, as Vortex would have extracted them.
function seedExtract(files) {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(extractPath, file);
    nodeFs.mkdirSync(path.dirname(target), { recursive: true });
    nodeFs.writeFileSync(target, content);
  }
}

function extracted(file) {
  return nodeFs.readFileSync(path.join(extractPath, file), 'utf8');
}

// A file the mod has already deployed and the user then edited.
function seedDeployed(destination, content) {
  const target = path.join(gamePath, 'Data', destination);
  nodeFs.mkdirSync(path.dirname(target), { recursive: true });
  nodeFs.writeFileSync(target, content);
}

function removeDeployed(destination) {
  nodeFs.rmSync(path.join(gamePath, 'Data', destination), { force: true });
}

function makeState({ mods = {}, downloads = {}, keepIniOnUpdate = true } = {}) {
  return {
    settings: {
      fallout76: { keepIniOnUpdate },
      gameMode: { discovered: { fallout76: { path: gamePath } } },
    },
    persistent: {
      mods: { fallout76: mods },
      downloads: { files: downloads },
    },
  };
}

function makeApi(state) {
  return { store: { getState: () => state } };
}

// Old mod installed from file id 10, new download is file id 11.
function updateState({ keepIniOnUpdate = true } = {}) {
  return makeState({
    keepIniOnUpdate,
    mods: { mod1: { attributes: { fileId: 10, iniFiles: ['config.ini'] } } },
    downloads: { 'archive-2': { modInfo: { fileId: 11 } } },
  });
}

const UPDATE_DETAILS = { archiveId: 'archive-2', previousAttributes: { fileId: 10 } };

function runInstall(state, details, files = ['config.ini']) {
  return installAndRegisterArchives(files, extractPath, 'fallout76',
    undefined, undefined, undefined, 'C:/downloads/Mod-1-11-1700000000.7z', details,
    makeApi(state));
}

test('an install with no replaced mod is fresh', () => {
  assert.equal(classifyInstall(undefined, {}), 'fresh');
});

test('the same file id means a reinstall, another file id an update', () => {
  assert.equal(classifyInstall({ fileId: 10 }, { fileId: 10 }), 'reinstall');
  assert.equal(classifyInstall({ fileId: 10 }, { fileId: 11 }), 'update');
  // The id arrives as a number or a string depending on where it came from.
  assert.equal(classifyInstall({ fileId: 10 }, { fileId: '10' }), 'reinstall');
});

test('the same archive hash means a reinstall', () => {
  assert.equal(classifyInstall({ fileMD5: 'abcd' }, { fileMD5: 'ABCD' }), 'reinstall');
});

test('an archive that cannot be identified counts as an update', () => {
  // A local "Install From File" has no download to compare; keeping the user's
  // .ini is the safe side of that guess.
  assert.equal(classifyInstall({ version: '1.0' }, {}), 'update');
});

test('updating a mod keeps the .ini already in the game folder', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await runInstall(updateState(), UPDATE_DETAILS);

  assert.equal(extracted('config.ini'), 'edited=by-user\r\n');
});

test('reinstalling the same file puts the archive .ini back', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');

  // The same download installed again: Vortex replaces the mod, and the user asked
  // for the mod's own files back.
  await runInstall(updateState(), {
    archiveId: 'archive-2',
    previousAttributes: { fileId: 11, iniFiles: ['config.ini'] },
  });

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('a using variant install still reads the file the old mod has deployed', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');

  // Installing as a variant does not remove the old mod, so nothing was rescued and
  // the deployed file is still in place.
  await runInstall(updateState(), UPDATE_DETAILS);

  assert.equal(extracted('config.ini'), 'edited=by-user\r\n');
});

test('with the setting off an update overwrites the .ini', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await runInstall(updateState({ keepIniOnUpdate: false }), UPDATE_DETAILS);

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('a fresh install writes the archive .ini even when one exists', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await runInstall(makeState(), undefined);

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('the installer records the mod .ini files for a later update', async () => {
  seedExtract({ 'Mod.ba2': '', 'config.ini': 'a=1\r\n', 'Data/sub/other.ini': 'b=2\r\n' });

  const result = await runInstall(makeState(), undefined,
    ['Mod.ba2', 'config.ini', 'Data/sub/other.ini']);

  const attribute = result.instructions
    .find((instruction) => instruction.type === 'attribute' && instruction.key === 'iniFiles');
  assert.deepEqual(attribute.value, ['config.ini', 'sub/other.ini']);
});

test('non-.ini files are never touched', async () => {
  seedExtract({ 'readme.txt': 'from=archive\r\n' });
  seedDeployed('readme.txt', 'edited=by-user\r\n');

  await runInstall(updateState(), UPDATE_DETAILS, ['readme.txt']);

  assert.equal(extracted('readme.txt'), 'from=archive\r\n');
});

test('the replace flow restores the .ini rescued before the old mod was removed', async () => {
  const state = updateState();
  seedDeployed('config.ini', 'edited=by-user\r\n');

  // Vortex undeploys the old mod (deleting Data/config.ini) before it installs.
  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  removeDeployed('config.ini');
  assert.equal(nodeFs.existsSync(path.join(gamePath, 'Data', 'config.ini')), false);

  seedExtract({ 'config.ini': 'from=archive\r\n' });
  await runInstall(state, UPDATE_DETAILS);

  assert.equal(extracted('config.ini'), 'edited=by-user\r\n');
  // The copy is consumed by the install instead of being left behind.
  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('a reinstall discards the rescued copy instead of restoring it', async () => {
  const state = updateState();
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  removeDeployed('config.ini');

  seedExtract({ 'config.ini': 'from=archive\r\n' });
  await runInstall(state, {
    archiveId: 'archive-2',
    previousAttributes: { fileId: 11, iniFiles: ['config.ini'] },
  });

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('an uninstall keeps nothing', async () => {
  const state = updateState();
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: false });

  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('removal handling ignores other games, missing files and missing attributes', async () => {
  const state = updateState();

  await keepIniFilesBeforeRemoval(makeApi(state), 'skyrim', ['mod1'],
    { willBeReplaced: true });
  // The mod ships an .ini that is not deployed (disabled mod, manual deletion).
  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  // A mod installed before this extension recorded .ini files.
  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['unknown'],
    { willBeReplaced: true });

  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('an unreadable game path does not break the removal', async () => {
  const state = makeState({
    mods: { mod1: { attributes: { iniFiles: ['config.ini'] } } },
  });
  state.settings.gameMode.discovered.fallout76.path = undefined;

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });

  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});
