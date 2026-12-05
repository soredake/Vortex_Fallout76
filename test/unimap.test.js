'use strict';

// Tests for the UniMap integration (Data/UniMapConfig.xml).
//
// The map book info comes from the mods' own UniMap_MapBooks/ XML files,
// so most cases build a mod with the `unimapbooks` attribute the installer
// records, and the installer cases read a real XML fixture. Everything runs
// in plain Node: index.js is loaded with stubbed Vortex modules
// (test/helpers) and the game folder is a temporary directory.

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');
const stub = install();
stub.modules['vortex-api'].selectors.activeProfileId = () => 'profile1';

const unimap = require(path.join(__dirname, '..', 'lib', 'unimap.js'));
const { installAndRegisterArchives } = require(path.join(__dirname, '..', 'lib', 'installer.js'));
const {
  GAME_ID,
  SETTING_UNIMAP_PRUNED,
  SET_UNIMAP_PRUNED,
} = require(path.join(__dirname, '..', 'lib', 'game.js'));

test.after(() => stub.restore());

let gamePath;

test.beforeEach(() => {
  gamePath = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-unimap-'));
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
});

test.afterEach(() => {
  nodeFs.rmSync(gamePath, { recursive: true, force: true });
});

const UNIMAP_CONFIG_PATH = () => path.join(gamePath, 'Data', 'UniMapConfig.xml');

// What UniMap ships: sample entries in MapBooks and MapPages sections.
const SHIPPED_CONFIG = [
  '[Archive]',
  'sResourceArchive2List=UniMap.ba2,UniMapSampleMap4K.ba2',
  '',
  '[MapBooks]',
  '<MapBook Book="1">UniMap_MapBooks\\SampleMap.xml</MapBook>',
  '',
  '[MapPages]',
  '<MapPages Book="1">2</MapPages>',
  '',
].join('\r\n') + '\r\n';

function writeConfig(content) {
  nodeFs.writeFileSync(UNIMAP_CONFIG_PATH(), content, 'utf8');
}

function readConfig() {
  return nodeFs.readFileSync(UNIMAP_CONFIG_PATH(), 'utf8');
}

function modWithBooks(books) {
  return { installationPath: 'staging folder', attributes: { unimapbooks: books } };
}

function makeState({ mods = {}, modState = {}, profileGameId = GAME_ID } = {}) {
  return {
    settings: {
      gameMode: { discovered: { [GAME_ID]: { path: gamePath } } },
      [GAME_ID]: {},
    },
    persistent: {
      profiles: { profile1: { gameId: profileGameId, modState } },
      mods: { [GAME_ID]: mods },
    },
  };
}

function makeApi(state, notifications = []) {
  return {
    notifications,
    store: {
      getState: () => state,
      dispatch: (action) => {
        if (action.type !== SET_UNIMAP_PRUNED) return;
        state.settings[GAME_ID] = {
          ...state.settings[GAME_ID],
          [SETTING_UNIMAP_PRUNED]: action.payload,
        };
      },
    },
    sendNotification: (notification) => notifications.push(notification),
  };
}

// ---------------------------------------------------------------------------
// XML parsing
// ---------------------------------------------------------------------------

test('parseMapBookXml finds the highest page number', () => {
  const xml = [
    '<MapBook>',
    '  <Map Page="1"/>',
    '  <Map Page="2"/>',
    '  <Map Page="5"/>',
    '  <Map Page="3"/>',
    '</MapBook>',
  ].join('\n');
  assert.equal(unimap.parseMapBookXml(xml), 5);
});

test('parseMapBookXml handles single page', () => {
  const xml = '<MapBook><Map Page="1"/></MapBook>';
  assert.equal(unimap.parseMapBookXml(xml), 1);
});

test('parseMapBookXml returns 0 for no pages', () => {
  const xml = '<MapBook><Other/></MapBook>';
  assert.equal(unimap.parseMapBookXml(xml), 0);
});

test('parseMapBookXml handles different quote styles', () => {
  const xml = '<Map Page=\'3\' /><Map Page="4" />';
  assert.equal(unimap.parseMapBookXml(xml), 4);
});

test('parseMapBookXml handles self-closing and open-close tags', () => {
  const xml = '<Map Page="1"></Map><Map Page="2"/>';
  assert.equal(unimap.parseMapBookXml(xml), 2);
});

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

test('normalizeMapBookName strips path, extension and normalizes', () => {
  assert.equal(unimap.normalizeMapBookName('UniMap_MapBooks\\Example.xml'), 'example');
  assert.equal(unimap.normalizeMapBookName('Example.xml'), 'example');
  assert.equal(unimap.normalizeMapBookName('EXAMPLE.XML'), 'example');
  assert.equal(unimap.normalizeMapBookName('My Map Book.xml'), 'mymapbook');
});

// ---------------------------------------------------------------------------
// Reading config sections
// ---------------------------------------------------------------------------

test('extractMapBookEntries reads entries from MapBooks section', () => {
  const doc = unimap.readUnimapConfig(SHIPPED_CONFIG);
  const entries = unimap.extractMapBookEntries(doc);
  assert.deepEqual(entries, [{ bookNumber: 1, fileName: 'UniMap_MapBooks\\SampleMap.xml' }]);
});

test('extractMapPagesEntries reads entries from MapPages section', () => {
  const doc = unimap.readUnimapConfig(SHIPPED_CONFIG);
  const entries = unimap.extractMapPagesEntries(doc);
  assert.deepEqual(entries, [{ bookNumber: 1, pages: 2 }]);
});

test('extractMapBookEntries returns empty for missing section', () => {
  const config = '[Archive]\nsResourceArchive2List=\n';
  const doc = unimap.readUnimapConfig(config);
  assert.deepEqual(unimap.extractMapBookEntries(doc), []);
});

// ---------------------------------------------------------------------------
// Editing the file
// ---------------------------------------------------------------------------

test('addUnimapEntries adds a missing map book', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 3 }]);

  assert.equal(result.addedBooks.length, 1);
  assert.equal(result.addedBooks[0].fileName, 'MyMap.xml');
  assert.equal(result.addedBooks[0].bookNumber, 2);
  assert.equal(result.addedPages[0].pages, 3);

  const content = result.content;
  assert.ok(content.includes('<MapBook Book="2">UniMap_MapBooks\\MyMap.xml</MapBook>'));
  assert.ok(content.includes('<MapPages Book="2">3</MapPages>'));
});

test('addUnimapEntries does not duplicate an entry', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'SampleMap.xml', pages: 2 }]);

  assert.equal(result.addedBooks.length, 0);
  assert.equal(result.content, SHIPPED_CONFIG);
});

test('addUnimapEntries uses next available book number', () => {
  const config = SHIPPED_CONFIG.replace('Book="1"', 'Book="5"');
  const result = unimap.addUnimapEntries(config, [{ name: 'MyMap.xml', pages: 1 }]);

  assert.equal(result.addedBooks[0].bookNumber, 1);
});

test('addUnimapEntries creates sections when missing', () => {
  const config = '[Archive]\nsResourceArchive2List=UniMap.ba2\n';
  const result = unimap.addUnimapEntries(config, [{ name: 'MyMap.xml', pages: 1 }]);

  assert.ok(result.content.includes('[MapBooks]'));
  assert.ok(result.content.includes('[MapPages]'));
  assert.ok(result.content.includes('<MapBook Book="1">UniMap_MapBooks\\MyMap.xml</MapBook>'));
  assert.ok(result.content.includes('<MapPages Book="1">1</MapPages>'));
});

test('removeUnimapEntries removes the named entry', () => {
  const result = unimap.removeUnimapEntries(SHIPPED_CONFIG, [{ name: 'SampleMap.xml' }]);

  assert.equal(result.removedBooks.length, 1);
  assert.equal(result.removedBooks[0].fileName, 'UniMap_MapBooks\\SampleMap.xml');
  assert.ok(!result.content.includes('SampleMap.xml'));
});

test('removeUnimapEntries leaves an absent entry and the file alone', () => {
  const result = unimap.removeUnimapEntries(SHIPPED_CONFIG, [{ name: 'Missing.xml' }]);

  assert.equal(result.removedBooks.length, 0);
  assert.equal(result.content, SHIPPED_CONFIG);
});

test('reconcileUnimapEntries adds enabled mods and drops uninstalled ones', () => {
  const result = unimap.reconcileUnimapEntries(SHIPPED_CONFIG,
    [{ name: 'MyMap.xml', pages: 3 }], [{ name: 'SampleMap.xml' }]);

  assert.equal(result.added.length, 1);
  assert.equal(result.added[0].fileName, 'MyMap.xml');
  assert.equal(result.removed.length, 1);
  assert.equal(result.removed[0].fileName, 'UniMap_MapBooks\\SampleMap.xml');
  assert.ok(result.content.includes('MyMap.xml'));
  assert.ok(!result.content.includes('SampleMap.xml'));
});

test('reconcileUnimapEntries keeps a pruned name a reinstalled mod needs again', () => {
  const result = unimap.reconcileUnimapEntries('SampleMap.xml\r\n',
    [{ name: 'SampleMap.xml', pages: 2 }], [{ name: 'SampleMap.xml' }]);

  assert.equal(result.added.length, 1);
  assert.equal(result.removed.length, 0);
  assert.ok(result.content.includes('SampleMap.xml'));
});

// ---------------------------------------------------------------------------
// Against a real Data/UniMapConfig.xml
// ---------------------------------------------------------------------------

test('update adds the map book entries of enabled mods', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 3 }]) },
    modState: { mapmod: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  const content = readConfig();
  assert.ok(content.includes('<MapBook Book="2">UniMap_MapBooks\\MyMap.xml</MapBook>'));
  assert.ok(content.includes('<MapPages Book="2">3</MapPages>'));
});

test('update does not duplicate an entry that is already listed', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'SampleMap.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  assert.equal(readConfig(), SHIPPED_CONFIG);
});

test('update removes the entry of a disabled mod and leaves unknown entries alone', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 1 }]) },
    modState: { mapmod: { enabled: false }, ghost: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  // MyMap is installed but disabled, so it is not deployed; SampleMap and the
  // shipped entries belong to no installed mod and are left alone.
  const content = readConfig();
  assert.ok(!content.includes('MyMap.xml'));
  assert.ok(content.includes('SampleMap.xml'));
});

test('update never creates a missing UniMapConfig.xml', async () => {
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 1 }]) },
    modState: { mapmod: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  assert.equal(nodeFs.existsSync(UNIMAP_CONFIG_PATH()), false);
});

test('update ignores profiles of other games', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 1 }]) },
    modState: { mapmod: { enabled: true } },
    profileGameId: 'skyrimse',
  });

  await unimap.updateUnimapConfig(makeApi(state));

  assert.equal(readConfig(), SHIPPED_CONFIG);
});

test('uninstall removes the entry, and a later deployment cannot bring it back', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'SampleMap.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const api = makeApi(state);

  // Vortex emits will-remove-mods while the mod record still exists.
  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['mapmod'], {});
  assert.deepEqual(unimap.getPrunedUnimapEntries(state), [{ name: 'SampleMap.xml', pages: 2 }]);

  // The mod is gone afterwards, so the next refresh drops its entry.
  delete state.persistent.mods[GAME_ID].mapmod;
  delete state.persistent.profiles.profile1.modState.mapmod;
  await unimap.updateUnimapConfig(api);
  const content = readConfig();
  assert.ok(!content.includes('SampleMap.xml'));

  // A deployment copies UniMap's own UniMapConfig.xml back into place.
  writeConfig(SHIPPED_CONFIG);
  await unimap.updateUnimapConfig(api);
  assert.ok(!readConfig().includes('SampleMap.xml'));
});

test('a replaced mod (update or reinstall) is not pruned', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'SampleMap.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const api = makeApi(state);

  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['mapmod'], { willBeReplaced: true });

  assert.deepEqual(unimap.getPrunedUnimapEntries(state), []);
});

test('reinstalling the mod adds its entry back', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'SampleMap.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const api = makeApi(state);

  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['mapmod'], {});
  delete state.persistent.mods[GAME_ID].mapmod;
  delete state.persistent.profiles.profile1.modState.mapmod;
  await unimap.updateUnimapConfig(api);
  assert.ok(!readConfig().includes('SampleMap.xml'));

  state.persistent.mods[GAME_ID].mapmod = modWithBooks([{ name: 'SampleMap.xml', pages: 2 }]);
  state.persistent.profiles.profile1.modState.mapmod = { enabled: true };
  await unimap.updateUnimapConfig(api);

  assert.ok(readConfig().includes('SampleMap.xml'));
});

test('an entry another enabled mod needs is not removed', async () => {
  writeConfig('[Archive]\nsResourceArchive2List=UniMap.ba2\n[MapBooks]\n<MapBook Book="1">UniMap_MapBooks\\SampleMap.xml</MapBook>\n[MapPages]\n<MapPages Book="1">2</MapPages>\n');
  const state = makeState({
    mods: {
      oldVersion: modWithBooks([{ name: 'SampleMap.xml', pages: 2 }]),
      newVersion: modWithBooks([{ name: 'SampleMap.xml', pages: 2 }]),
    },
    modState: { oldVersion: { enabled: true }, newVersion: { enabled: true } },
  });
  const api = makeApi(state);

  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['oldVersion'], {});
  delete state.persistent.mods[GAME_ID].oldVersion;
  delete state.persistent.profiles.profile1.modState.oldVersion;
  await unimap.updateUnimapConfig(api);

  assert.ok(readConfig().includes('SampleMap.xml'));
});

test('capture ignores other games and unknown mods', async () => {
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'SampleMap.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const api = makeApi(state);

  unimap.captureUnimapEntriesForRemoval(api, 'skyrimse', ['mapmod'], {});
  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['missing'], {});

  assert.deepEqual(unimap.getPrunedUnimapEntries(state), []);
});

test('an unreadable UniMapConfig.xml is reported as an error notification', async () => {
  // A directory at the config path is a read error the user can act on.
  nodeFs.mkdirSync(UNIMAP_CONFIG_PATH());
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 1 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const notifications = [];

  await unimap.updateUnimapConfig(makeApi(state, notifications));

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'error');
  assert.equal(notifications[0].id, 'fallout76-unimap-read-error');
});

// ---------------------------------------------------------------------------
// The installer records what an archive provides
// ---------------------------------------------------------------------------

function installState() {
  return {
    settings: {
      [GAME_ID]: {},
      gameMode: { discovered: { [GAME_ID]: { path: gamePath } } },
    },
    persistent: { mods: { [GAME_ID]: {} }, downloads: { files: {} } },
  };
}

test('an install records the UniMap books its archives provide', async () => {
  const extractPath = path.join(gamePath, 'extract');
  const booksDir = path.join(extractPath, 'UniMap_MapBooks');
  nodeFs.mkdirSync(booksDir, { recursive: true });
  nodeFs.writeFileSync(path.join(booksDir, 'MyMap.xml'), '<MapBook><Map Page="1"/><Map Page="2"/><Map Page="3"/></MapBook>');

  const api = makeApi(installState());

  const result = await installAndRegisterArchives(['UniMap_MapBooks/MyMap.xml'], extractPath,
    GAME_ID, undefined, undefined, false, 'C:/downloads/MyMap.7z', undefined, api);

  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  const bookAttr = attributes.find((a) => a.key === 'unimapbooks');
  assert.ok(bookAttr, 'unimapbooks attribute should be recorded');
  assert.equal(bookAttr.value.length, 1);
  assert.equal(bookAttr.value[0].name, 'MyMap.xml');
  assert.equal(bookAttr.value[0].pages, 3);
});

test('an install records UniMap books shipped as loose files in the mod archive', async () => {
  const extractPath = path.join(gamePath, 'extract');
  const booksDir = path.join(extractPath, 'UniMap_MapBooks');
  nodeFs.mkdirSync(booksDir, { recursive: true });
  nodeFs.writeFileSync(path.join(booksDir, 'MyMap.xml'), '<MapBook><Map Page="1"/></MapBook>');
  nodeFs.writeFileSync(path.join(booksDir, 'OtherMap.xml'), '<MapBook><Map Page="5"/></MapBook>');

  const api = makeApi(installState());

  const result = await installAndRegisterArchives(
    ['UniMap_MapBooks/MyMap.xml', 'UniMap_MapBooks/OtherMap.xml'], extractPath,
    GAME_ID, undefined, undefined, false, 'C:/downloads/MapPack.zip', undefined, api);

  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  const bookAttr = attributes.find((a) => a.key === 'unimapbooks');
  assert.ok(bookAttr, 'unimapbooks attribute should be recorded');
  assert.equal(bookAttr.value.length, 2);
  const names = bookAttr.value.map((b) => b.name).sort();
  assert.deepEqual(names, ['MyMap.xml', 'OtherMap.xml']);
});

test('a DLL mod in the game folder records no UniMap books', async () => {
  const extractPath = path.join(gamePath, 'extract');
  nodeFs.mkdirSync(extractPath, { recursive: true });
  nodeFs.writeFileSync(path.join(extractPath, 'dxgi.dll'), 'dll-bytes');
  const booksDir = path.join(extractPath, 'UniMap_MapBooks');
  nodeFs.mkdirSync(booksDir, { recursive: true });
  nodeFs.writeFileSync(path.join(booksDir, 'MyMap.xml'), '<MapBook><Map Page="1"/></MapBook>');

  const api = makeApi(installState());

  const result = await installAndRegisterArchives(['dxgi.dll', 'UniMap_MapBooks/MyMap.xml'],
    extractPath, GAME_ID, undefined, undefined, false, 'C:/downloads/DLL.7z', undefined, api);

  // The game only loads archives from Data/, and this mod deploys next to the exe.
  const keys = result.instructions
    .filter((instruction) => instruction.type === 'attribute')
    .map((instruction) => instruction.key);
  assert.deepEqual(keys, ['rootDlls']);
});