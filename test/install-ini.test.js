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
const { keepIniFilesBeforeRemoval, forgetUsedIniFiles, rescuePath, readIniToKeep,
  rememberUsedIniFiles, isKeptFile } =
  require(path.join(__dirname, '..', 'lib', 'ini-rescue.js'));
test.after(() => stub.restore());

let tempRoot;
let gamePath;
let extractPath;
let stagingRoot;

test.beforeEach(() => {
  tempRoot = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-mod-ini-'));
  // Both the INI folder and the rescue folder resolve through this path.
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

// The archive's own files, as Vortex would have extracted them.
function seedExtract(files) {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(extractPath, file);
    nodeFs.mkdirSync(path.dirname(target), { recursive: true });
    nodeFs.writeFileSync(target, content);
  }
}

// A valid GNRL archive with no files in it: an install whose archive check has to pass
// needs a real header, because a damaged .ba2 now refuses the install.
function emptyArchive() {
  const header = Buffer.alloc(24);
  header.write('BTDX', 0, 'latin1');
  header.writeUInt32LE(1, 4);
  header.write('GNRL', 8, 'latin1');
  header.writeUInt32LE(0, 12);
  header.writeBigUInt64LE(24n, 16);
  return header;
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

// A file the mod deployed into the game folder itself, the way a DLL mod (XSCAL)
// puts `dxgi.dll` and `xscal.ini` next to the executable.
function seedGameFile(file, content) {
  const target = path.join(gamePath, file);
  nodeFs.mkdirSync(path.dirname(target), { recursive: true });
  nodeFs.writeFileSync(target, content);
}

function removeGameFile(file) {
  nodeFs.rmSync(path.join(gamePath, file), { force: true });
}

// The mod's staging folder, which is what Vortex deletes after the removal and what
// the rescue reads the list of .ini files from.
function seedStaged(destination) {
  const target = path.join(stagingRoot, 'mod1', destination);
  nodeFs.mkdirSync(path.dirname(target), { recursive: true });
  nodeFs.writeFileSync(target, 'as shipped by the mod\r\n');
}

// A download record as Vortex stores one: Nexus ids under `modInfo.nexus.ids`
// (that is where queryDLInfo writes them), the hash once the download is finalized
// and the file name on the record itself.
function nexusDownload({ fileId, modId = 1, md5, name }) {
  return {
    modInfo: { source: 'nexus', nexus: { ids: { modId, fileId } } },
    fileMD5: md5,
    localPath: name,
    state: 'finished',
  };
}

function makeState({ mods = {}, downloads = {}, keepIniOnUpdate = true } = {}) {
  return {
    settings: {
      fallout76: { keepIniOnUpdate },
      mods: { installPath: { fallout76: stagingRoot } },
      gameMode: { discovered: { fallout76: { path: gamePath } } },
    },
    persistent: {
      mods: { fallout76: mods },
      downloads: { files: downloads },
    },
  };
}

// `dialogAnswers` stands in for the user pressing Continue with these checkbox
// values; every call is recorded in `dialogs`.
function makeApi(state, { dialogAnswer } = {}) {
  const dialogs = [];
  const api = { store: { getState: () => state }, dialogs };

  if (dialogAnswer !== undefined) {
    api.showDialog = async (type, title, content, actions) => {
      dialogs.push({ type, title, content, actions });
      return { action: 'Continue', input: dialogAnswer };
    };
  }

  return api;
}

// Old mod installed from file id 10, the new download is file id 11.
function updateState({ keepIniOnUpdate = true, downloads } = {}) {
  return makeState({
    keepIniOnUpdate,
    mods: { mod1: { installationPath: 'mod1' } },
    downloads: downloads || {
      'archive-2': nexusDownload({ fileId: 11, md5: 'md5-new', name: 'Mod-1-11-1700000000.7z' }),
    },
  });
}

const UPDATE_DETAILS = {
  archiveId: 'archive-2',
  previousAttributes: {
    fileId: 10,
    fileMD5: 'md5-old',
    fileName: 'Mod-1-10-1600000000.7z',
    name: 'My Mod',
  },
};

// The same download installed again.
const REINSTALL_DETAILS = {
  archiveId: 'archive-2',
  previousAttributes: {
    fileId: 11,
    fileMD5: 'md5-new',
    fileName: 'Mod-1-11-1700000000.7z',
    name: 'My Mod',
  },
};

function runInstall(state, details, { files = ['config.ini'], api, unattended } = {}) {
  return installAndRegisterArchives(files, extractPath, 'fallout76',
    undefined, undefined, unattended, 'C:/downloads/Mod-1-11-1700000000.7z', details,
    api || makeApi(state));
}

test('classifyInstall: a fresh install has nothing to compare', () => {
  assert.deepEqual(classifyInstall(undefined, {}), { kind: 'fresh', rule: 'noPreviousMod' });
});

test('classifyInstall: the same file id means a reinstall', () => {
  assert.deepEqual(classifyInstall({ fileId: 10 }, { fileId: 10 }),
    { kind: 'reinstall', rule: 'sameFileId' });
  // The id arrives as a number or a string depending on where it came from.
  assert.deepEqual(classifyInstall({ fileId: 10 }, { fileId: '10' }),
    { kind: 'reinstall', rule: 'sameFileId' });
});

test('classifyInstall: the same archive hash means a reinstall', () => {
  assert.deepEqual(classifyInstall({ fileMD5: 'abcd' }, { fileMD5: 'ABCD' }),
    { kind: 'reinstall', rule: 'sameArchiveHash' });
});

test('classifyInstall: the same archive file name means a reinstall', () => {
  // A download record without ids or a hash still identifies the archive it is.
  assert.deepEqual(classifyInstall({ fileName: 'Mod-1-11-1.7z' }, { fileName: 'mod-1-11-1.7z' }),
    { kind: 'reinstall', rule: 'sameArchiveName' });
});

test('classifyInstall: a reinstall matches on the file name, not on the download path', () => {
  // The attributes keep the full download path, and the path the user took may have
  // landed somewhere else entirely: only the file name identifies a reinstall.
  assert.deepEqual(classifyInstall(
    { fileId: 10, fileMD5: 'md5-old', fileName: 'C:\\Users\\user\\Downloads\\Mod-1-11-1700000000.7z' },
    { fileId: 11, fileMD5: 'md5-new', fileName: 'C:\\Downloads\\Mod-1-11-1700000000.7z' }),
    { kind: 'reinstall', rule: 'sameArchiveName' });
});

test('classifyInstall: a different archive is an update, and says why', () => {
  assert.deepEqual(
    classifyInstall({ fileId: 1, fileMD5: 'a', fileName: 'x.7z' },
      { fileId: 2, fileMD5: 'b', fileName: 'y.7z' }),
    { kind: 'update', rule: 'unidentifiedArchive' });
  // A local "Install From File" has no download to compare at all.
  assert.deepEqual(classifyInstall({ version: '1.0' }, {}),
    { kind: 'update', rule: 'unidentifiedArchive' });
});

test('updating a mod keeps the .ini already in the game folder', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await runInstall(updateState(), UPDATE_DETAILS);

  assert.equal(extracted('config.ini'), 'edited=by-user\r\n');
});

test('isKeptFile covers .ini files and only UniMapConfig.xml', () => {
  assert.equal(isKeptFile('config.ini'), true);
  assert.equal(isKeptFile('UniMapConfig.xml'), true);
  assert.equal(isKeptFile('sub/UNIMAPCONFIG.XML'), true);
  assert.equal(isKeptFile('UniMapSettings.xml'), false);
  assert.equal(isKeptFile('UniMapConfig.xml.bak'), false);
});

test('kept-file paths that escape the game folder are refused', async () => {
  // Destinations come from the mod archive, so `..` is a real possibility; it must
  // never make the kept copy land outside the folder it is read from.
  assert.equal(await readIniToKeep('../../../../evil.ini', gamePath, false), undefined);
  assert.equal(rescuePath('../../../../evil.ini'), undefined);
});

test('updating a mod keeps UniMapConfig.xml', async () => {
  seedExtract({ 'UniMapConfig.xml': 'from=archive\r\n' });
  seedDeployed('UniMapConfig.xml', 'edited=by-user\r\n');

  await runInstall(updateState(), UPDATE_DETAILS, { files: ['UniMapConfig.xml'] });

  assert.equal(extracted('UniMapConfig.xml'), 'edited=by-user\r\n');
});

test('only UniMapConfig.xml gets the XML protection', async () => {
  seedExtract({ 'UniMapSettings.xml': 'from=archive\r\n' });
  seedDeployed('UniMapSettings.xml', 'edited=by-user\r\n');

  await runInstall(updateState(), UPDATE_DETAILS, { files: ['UniMapSettings.xml'] });

  assert.equal(extracted('UniMapSettings.xml'), 'from=archive\r\n');
});

test('an update asks nothing', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');
  const api = makeApi(updateState(), { dialogAnswer: { overwriteIniFiles: true } });

  await runInstall(updateState(), UPDATE_DETAILS, { api });

  assert.equal(api.dialogs.length, 0);
});

test('the download Nexus id is what identifies a reinstall', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');
  // Only the id matches: the hash and file name of the record are missing.
  const state = updateState({
    downloads: { 'archive-2': { modInfo: { nexus: { ids: { fileId: 11 } } } } },
  });

  await runInstall(state, { archiveId: 'archive-2', previousAttributes: { fileId: 11 } });

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('an older download record with modInfo.ids is still recognised', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');
  const state = updateState({
    downloads: { 'archive-2': { modInfo: { ids: { fileId: 11 } } } },
  });

  await runInstall(state, { archiveId: 'archive-2', previousAttributes: { fileId: 11 } });

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('a download without ids or hash is identified by its file name', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');
  const state = updateState({
    downloads: { 'archive-2': { localPath: 'Mod-1-11-1700000000.7z' } },
  });

  await runInstall(state, {
    archiveId: 'archive-2',
    previousAttributes: { fileName: 'Mod-1-11-1700000000.7z' },
  });

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('reinstalling asks, and the default answer puts the archive .ini back', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');
  const api = makeApi(updateState(), { dialogAnswer: { overwriteIniFiles: true } });

  await runInstall(updateState(), REINSTALL_DETAILS, { api });

  assert.equal(api.dialogs.length, 1);
  const dialog = api.dialogs[0];
  assert.equal(dialog.type, 'question');
  assert.equal(dialog.content.checkboxes.length, 1);
  assert.equal(dialog.content.checkboxes[0].text, 'Overwrite config files');
  assert.equal(dialog.content.checkboxes[0].value, true, 'overwrite is the default');
  assert.match(dialog.content.text, /My Mod/, 'the dialog names the mod');
  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('unticking "Overwrite config files" keeps the edited .ini on a reinstall', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');
  const api = makeApi(updateState(), { dialogAnswer: { overwriteIniFiles: false } });

  await runInstall(updateState(), REINSTALL_DETAILS, { api });

  assert.equal(api.dialogs.length, 1);
  assert.equal(extracted('config.ini'), 'edited=by-user\r\n');
});

test('a reinstall with nothing to keep does not ask', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  const api = makeApi(updateState(), { dialogAnswer: { overwriteIniFiles: false } });

  await runInstall(updateState(), REINSTALL_DETAILS, { api });

  assert.equal(api.dialogs.length, 0);
  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('an unattended reinstall overwrites without asking', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');
  const api = makeApi(updateState(), { dialogAnswer: { overwriteIniFiles: false } });

  await runInstall(updateState(), REINSTALL_DETAILS, { api, unattended: true });

  assert.equal(api.dialogs.length, 0);
  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('a Vortex without showDialog still reinstalls', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await runInstall(updateState(), REINSTALL_DETAILS);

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

test('with the setting off an update overwrites UniMapConfig.xml too', async () => {
  seedExtract({ 'UniMapConfig.xml': 'from=archive\r\n' });
  seedDeployed('UniMapConfig.xml', 'edited=by-user\r\n');

  await runInstall(updateState({ keepIniOnUpdate: false }), UPDATE_DETAILS,
    { files: ['UniMapConfig.xml'] });

  assert.equal(extracted('UniMapConfig.xml'), 'from=archive\r\n');
});

test('a fresh install writes the archive .ini even when one exists', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await runInstall(makeState(), undefined);

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
});

test('a fresh install writes the archive UniMapConfig.xml even when one exists', async () => {
  seedExtract({ 'UniMapConfig.xml': 'from=archive\r\n' });
  seedDeployed('UniMapConfig.xml', 'edited=by-user\r\n');

  await runInstall(makeState(), undefined, { files: ['UniMapConfig.xml'] });

  assert.equal(extracted('UniMapConfig.xml'), 'from=archive\r\n');
});

test('the installer records archives but keeps no .ini list of its own', async () => {
  seedExtract({ 'Mod.ba2': emptyArchive(), 'config.ini': 'a=1\r\n', 'Data/sub/other.ini': 'b=2\r\n' });

  const result = await runInstall(makeState(), undefined,
    { files: ['Mod.ba2', 'config.ini', 'Data/sub/other.ini'] });

  const attributes = result.instructions.filter((instruction) => instruction.type === 'attribute');
  assert.deepEqual(attributes, [{ type: 'attribute', key: 'ba2archives', value: ['Mod.ba2'] }]);
});

test('an archive in a subfolder of Data is installed directly in Data', async () => {
  // Two top-level folders, so the single-wrapper-folder flattening does not apply and
  // the archive really would be deployed to Data/ModName/Mod.ba2.
  seedExtract({ 'ModName/Mod.ba2': emptyArchive(), 'Docs/readme.txt': '', 'Docs/INSTALL.txt': '' });
  const notifications = [];
  const state = makeState();
  const api = makeApi(state);
  api.sendNotification = (notification) => notifications.push(notification);

  const result = await runInstall(state, undefined,
    { files: ['ModName/Mod.ba2', 'Docs/readme.txt', 'Docs/INSTALL.txt'], api });

  const copies = result.instructions.filter((i) => i.type === 'copy');
  // The game only loads archives from Data/ itself, so only the archive moves; the
  // readme and install notes are documentation and are not deployed.
  assert.deepEqual(copies, [
    { type: 'copy', source: 'ModName/Mod.ba2', destination: 'Mod.ba2' },
  ]);

  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  assert.deepEqual(attributes,
    [{ type: 'attribute', key: 'ba2archives', value: ['Mod.ba2'] }]);

  const reported = notifications.filter((n) => n.id === 'fallout76-ba2-moved');
  assert.equal(reported.length, 1);
  assert.equal(reported[0].type, 'info');
  assert.match(reported[0].message, /ModName\/Mod\.ba2 as Mod\.ba2/);
});

test('two archives that would share one file name in Data refuse the install', async () => {
  seedExtract({ 'A/Mod.ba2': emptyArchive(), 'B/Mod.ba2': emptyArchive() });
  const notifications = [];
  const state = makeState();
  const api = makeApi(state);
  api.sendNotification = (notification) => notifications.push(notification);

  await assert.rejects(
    runInstall(state, undefined, { files: ['A/Mod.ba2', 'B/Mod.ba2'], api }),
    (err) => err.constructor.name === 'UserCanceled');

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'error');
  assert.match(notifications[0].message, /Mod\.ba2 from A\/Mod\.ba2 and B\/Mod\.ba2/);
});

test('an archive directly in Data is listed by its file name and not reported', async () => {
  seedExtract({ 'Mod.ba2': emptyArchive() });
  const notifications = [];
  const state = makeState();
  const api = makeApi(state);
  api.sendNotification = (notification) => notifications.push(notification);

  const result = await runInstall(state, undefined, { files: ['Mod.ba2'], api });

  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  assert.deepEqual(attributes,
    [{ type: 'attribute', key: 'ba2archives', value: ['Mod.ba2'] }]);
  assert.deepEqual(notifications.filter((n) => n.id === 'fallout76-ba2-moved'), []);
});

test('non-.ini files are never touched', async () => {
  seedExtract({ 'readme.txt': 'from=archive\r\n' });
  seedDeployed('readme.txt', 'edited=by-user\r\n');

  await runInstall(updateState(), UPDATE_DETAILS, { files: ['readme.txt'] });

  assert.equal(extracted('readme.txt'), 'from=archive\r\n');
});

test('the replace flow restores the .ini rescued before the old mod was removed', async () => {
  const state = updateState();
  seedStaged('config.ini');
  seedDeployed('config.ini', 'edited=by-user\r\n');

  // Vortex undeploys the old mod (deleting Data/config.ini) before it installs.
  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  removeDeployed('config.ini');
  assert.equal(nodeFs.existsSync(path.join(gamePath, 'Data', 'config.ini')), false);

  seedExtract({ 'config.ini': 'from=archive\r\n' });
  await runInstall(state, UPDATE_DETAILS);

  assert.equal(extracted('config.ini'), 'edited=by-user\r\n');
  // The copy is still there: Vortex has not reported the install as successful yet,
  // and until it does it is the only copy of the user's edits.
  assert.equal(nodeFs.readFileSync(rescuePath('config.ini'), 'utf8'), 'edited=by-user\r\n');

  await forgetUsedIniFiles('archive-2');
  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('the rescue reads a root mod .ini from the game folder, not Data', async () => {
  const state = makeState({
    mods: { mod1: { installationPath: 'mod1', type: 'fallout76-root' } },
  });
  seedStaged('xscal.ini');
  seedGameFile('xscal.ini', 'edited=by-user\r\n');
  // Left behind by an install from before the mod had a type: not where it deploys,
  // so reading it would save the wrong file.
  seedDeployed('xscal.ini', 'stale-copy\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });

  assert.equal(nodeFs.readFileSync(rescuePath('xscal.ini', true), 'utf8'),
    'edited=by-user\r\n');
  assert.equal(nodeFs.existsSync(rescuePath('xscal.ini')), false,
    'a root mod copy is not filed where a Data mod copy goes');
});

test('updating a root mod keeps the .ini it deployed into the game folder', async () => {
  const state = makeState({
    mods: { mod1: { installationPath: 'mod1', type: 'fallout76-root' } },
    downloads: {
      'archive-2': nexusDownload({ fileId: 11, md5: 'md5-new', name: 'XSCAL-1-11.7z' }),
    },
  });
  seedStaged('dxgi.dll');
  seedStaged('xscal.ini');
  seedGameFile('dxgi.dll', 'dll-bytes');
  seedGameFile('xscal.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  // Vortex undeploys the old mod before it installs the new archive.
  removeGameFile('dxgi.dll');
  removeGameFile('xscal.ini');

  seedExtract({ 'dxgi.dll': 'dll-bytes', 'xscal.ini': 'from=archive\r\n' });
  const details = { ...UPDATE_DETAILS, previousStagingFolder: path.join(stagingRoot, 'mod1') };
  const result = await runInstall(state, details, { files: ['dxgi.dll', 'xscal.ini'] });

  assert.equal(extracted('xscal.ini'), 'edited=by-user\r\n');
  assert.deepEqual(result.instructions[0], { type: 'setmodtype', value: 'fallout76-root' });
  assert.equal(nodeFs.readFileSync(rescuePath('xscal.ini', true), 'utf8'),
    'edited=by-user\r\n');

  await forgetUsedIniFiles('archive-2');
  assert.equal(nodeFs.existsSync(rescuePath('xscal.ini', true)), false);
});

test('a root mod that stops shipping its DLL still keeps its .ini from the game folder', async () => {
  const state = makeState({
    mods: { mod1: { installationPath: 'mod1', type: 'fallout76-root' } },
    downloads: {
      'archive-2': nexusDownload({ fileId: 11, md5: 'md5-new', name: 'XSCAL-1-11.7z' }),
    },
  });
  seedStaged('xscal.ini');
  // Nothing is rescued here: the deployed file is read directly, as the variant
  // flow does, and the type still says the mod deploys into the game folder.
  seedGameFile('xscal.ini', 'edited=by-user\r\n');
  seedExtract({ 'xscal.ini': 'from=archive\r\n' });

  const details = { ...UPDATE_DETAILS, previousStagingFolder: path.join(stagingRoot, 'mod1') };
  await runInstall(state, details, { files: ['xscal.ini'] });

  assert.equal(extracted('xscal.ini'), 'edited=by-user\r\n');
});

test('a nested .ini of a root mod stays under the game folder through rescue and restore', async () => {
  const state = makeState({
    mods: { mod1: { installationPath: 'mod1', type: 'fallout76-root' } },
    downloads: {
      'archive-2': nexusDownload({ fileId: 11, md5: 'md5-new', name: 'XSCAL-1-11.7z' }),
    },
  });
  seedStaged('dxgi.dll');
  seedStaged('xscal.ini');
  seedStaged('presets/extra.ini');
  seedGameFile('dxgi.dll', 'dll-bytes');
  seedGameFile('xscal.ini', 'edited=by-user\r\n');
  seedGameFile('presets/extra.ini', 'edited-nested\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  removeGameFile('dxgi.dll');
  removeGameFile('xscal.ini');
  removeGameFile('presets/extra.ini');

  // A subfolder is part of a destination, so it has to survive both legs as well.
  assert.equal(nodeFs.readFileSync(rescuePath('presets/extra.ini', true), 'utf8'),
    'edited-nested\r\n');
  assert.equal(nodeFs.existsSync(rescuePath('presets/extra.ini')), false);

  seedExtract({
    'dxgi.dll': 'dll-bytes',
    'xscal.ini': 'from=archive\r\n',
    'presets/extra.ini': 'from=archive\r\n',
  });
  const details = { ...UPDATE_DETAILS, previousStagingFolder: path.join(stagingRoot, 'mod1') };
  await runInstall(state, details, { files: ['dxgi.dll', 'xscal.ini', 'presets/extra.ini'] });

  assert.equal(extracted('xscal.ini'), 'edited=by-user\r\n');
  assert.equal(extracted('presets/extra.ini'), 'edited-nested\r\n');
});

test('the staging folder is walked for nested .ini files and UniMapConfig.xml', async () => {
  const state = updateState();
  seedStaged('config.ini');
  seedStaged('sub/other.ini');
  seedStaged('UniMapConfig.xml');
  seedStaged('UniMapSettings.xml');
  seedStaged('sub/readme.txt');
  seedDeployed('config.ini', 'edited=by-user\r\n');
  seedDeployed('sub/other.ini', 'also-edited\r\n');
  seedDeployed('UniMapConfig.xml', 'edited-xml\r\n');
  seedDeployed('UniMapSettings.xml', 'edited-other-xml\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });

  assert.equal(nodeFs.readFileSync(rescuePath('config.ini'), 'utf8'), 'edited=by-user\r\n');
  assert.equal(nodeFs.readFileSync(rescuePath('sub/other.ini'), 'utf8'), 'also-edited\r\n');
  assert.equal(nodeFs.readFileSync(rescuePath('UniMapConfig.xml'), 'utf8'), 'edited-xml\r\n');
  assert.equal(nodeFs.existsSync(rescuePath('UniMapSettings.xml')), false);
  assert.equal(nodeFs.existsSync(rescuePath('sub/readme.txt')), false);
});

test('unticking the checkbox also restores the .ini rescued before removal', async () => {
  const state = updateState();
  seedStaged('config.ini');
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  removeDeployed('config.ini');

  seedExtract({ 'config.ini': 'from=archive\r\n' });
  await runInstall(state, REINSTALL_DETAILS,
    { api: makeApi(state, { dialogAnswer: { overwriteIniFiles: false } }) });

  assert.equal(extracted('config.ini'), 'edited=by-user\r\n');

  await forgetUsedIniFiles('archive-2');
  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('a successful reinstall drops the rescued copy it did not restore', async () => {
  const state = updateState();
  seedStaged('config.ini');
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  removeDeployed('config.ini');

  seedExtract({ 'config.ini': 'from=archive\r\n' });
  await runInstall(state, REINSTALL_DETAILS,
    { api: makeApi(state, { dialogAnswer: { overwriteIniFiles: true } }) });

  assert.equal(extracted('config.ini'), 'from=archive\r\n');
  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), true, 'kept until the install succeeds');

  await forgetUsedIniFiles('archive-2');
  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('a failed install leaves the kept .ini copy in place', async () => {
  const state = updateState();
  seedStaged('config.ini');
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  removeDeployed('config.ini');

  seedExtract({ 'config.ini': 'from=archive\r\n' });
  await runInstall(state, UPDATE_DETAILS);

  // Vortex never emits did-install-mod when the install fails, and the old mod is
  // already gone, so the kept copy is all that is left of the user's edits.
  assert.equal(nodeFs.readFileSync(rescuePath('config.ini'), 'utf8'), 'edited=by-user\r\n');
});

test('a .ini that could not be written into the install keeps its copy', async () => {
  const state = updateState();
  seedStaged('config.ini');
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  removeDeployed('config.ini');

  // An extracted entry that cannot be written (here: it is a directory) makes the
  // install deploy the mod's own .ini, so the copy must survive the successful
  // install that follows.
  nodeFs.mkdirSync(path.join(extractPath, 'config.ini'), { recursive: true });
  await runInstall(state, UPDATE_DETAILS);

  await forgetUsedIniFiles('archive-2');
  assert.equal(nodeFs.readFileSync(rescuePath('config.ini'), 'utf8'), 'edited=by-user\r\n');
});

test('finishing an install only drops the copies that install used', async () => {
  seedExtract({ 'config.ini': 'from=archive\r\n' });
  nodeFs.mkdirSync(path.dirname(rescuePath('other.ini')), { recursive: true });
  nodeFs.writeFileSync(rescuePath('config.ini'), 'edited=by-user\r\n');
  nodeFs.writeFileSync(rescuePath('other.ini'), 'left-by-another-mod\r\n');

  // A fresh install of a mod that ships config.ini: it accounts for that file only.
  await runInstall(makeState(), undefined);
  await forgetUsedIniFiles(undefined);

  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
  assert.equal(nodeFs.existsSync(rescuePath('other.ini')), true);
});

test('installing two mods remembers each install apart, so an uninstall cannot drop the other', async () => {
  // Two installs can overlap (an install of one archive while another runs): each
  // one has to be forgettable on its own, and a forget must not take the other
  // install's copies.
  rememberUsedIniFiles('archive-2', ['a.ini']);
  rememberUsedIniFiles('archive-3', ['b.ini']);
  nodeFs.mkdirSync(path.dirname(rescuePath('a.ini')), { recursive: true });
  nodeFs.mkdirSync(path.dirname(rescuePath('b.ini')), { recursive: true });
  nodeFs.writeFileSync(rescuePath('a.ini'), 'edited-a=1\r\n');
  nodeFs.writeFileSync(rescuePath('b.ini'), 'edited-b=2\r\n');

  await forgetUsedIniFiles('archive-2');

  assert.equal(nodeFs.existsSync(rescuePath('a.ini')), false);
  assert.equal(nodeFs.existsSync(rescuePath('b.ini')), true,
    'the second install keeps its copies until it finishes');
});

test('an uninstall keeps nothing', async () => {
  const state = updateState();
  seedStaged('config.ini');
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: false });

  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('removal handling ignores other games, undeployed files and unknown mods', async () => {
  const state = updateState();
  seedStaged('config.ini');

  await keepIniFilesBeforeRemoval(makeApi(state), 'skyrim', ['mod1'],
    { willBeReplaced: true });
  // The mod ships an .ini that is not deployed (disabled mod, manual deletion).
  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });
  // A mod id that is not in the state has no staging folder to walk.
  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['unknown'],
    { willBeReplaced: true });

  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('a missing staging folder keeps nothing and does not throw', async () => {
  const state = updateState();
  seedDeployed('config.ini', 'edited=by-user\r\n');

  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });

  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});

test('an unknown staging path or game path does not break the removal', async () => {
  const state = updateState();
  seedStaged('config.ini');
  seedDeployed('config.ini', 'edited=by-user\r\n');

  const noStaging = updateState();
  delete noStaging.settings.mods;
  await keepIniFilesBeforeRemoval(makeApi(noStaging), 'fallout76', ['mod1'],
    { willBeReplaced: true });

  state.settings.gameMode.discovered.fallout76.path = undefined;
  await keepIniFilesBeforeRemoval(makeApi(state), 'fallout76', ['mod1'],
    { willBeReplaced: true });

  assert.equal(nodeFs.existsSync(rescuePath('config.ini')), false);
});
