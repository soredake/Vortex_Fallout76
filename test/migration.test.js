'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install, createStubModules } = require('./helpers/vortex-stub');
const { writeGnrlArchive } = require('./helpers/ba2-fixture');
const { makeSwf } = require('./helpers/swf-fixture');

// The classes the HUDTools modder guide requires a HUDModLoader widget to embed.
const HUDTOOLS_CLASSES = [
  'SharedHUDTools',
  'Shared.GlobalFunc',
  'Shared.HUDModes',
  'Shared.AS3.Data.BSUIDataManager',
  'Shared.AS3.Data.UIDataFromClient',
];

const baseVortexApi = createStubModules()['vortex-api'];

const walked = [];
const dispatched = [];
let failWalkFor = null;
// The files the walk reports; null means the fixed set the older cases expect.
let stagedFiles = null;

const stub = install({
  'vortex-api': {
    ...baseVortexApi,
    selectors: { ...baseVortexApi.selectors, installPath: () => 'C:/staging' },
    util: {
      ...baseVortexApi.util,
      walk: async (dir, callback) => {
        walked.push(dir);
        if (failWalkFor && dir.endsWith(failWalkFor)) {
          throw new Error('staging folder is gone');
        }
        if (stagedFiles) {
          for (const file of stagedFiles) callback(path.join(dir, file));
          return;
        }
        callback(path.join(dir, 'MyMod.ba2'));
        callback(path.join(dir, 'Archives', 'Nested.ba2'));
        callback(path.join(dir, 'textures', 'foo.dds'));
      },
    },
  },
});

const { migrate200, migrateDllMods, migrateHudWidgets, migrateUnimapBooks } =
  require(path.join(__dirname, '..', 'lib', 'migration.js'));

test.after(() => stub.restore());

let staging;

test.beforeEach(() => {
  walked.length = 0;
  dispatched.length = 0;
  failWalkFor = null;
  stagedFiles = null;
  staging = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-dll-migration-'));
});

test.afterEach(() => {
  nodeFs.rmSync(staging, { recursive: true, force: true });
});

function makeApi({ discovered = true, mods = { m1: { id: 'm1', installationPath: 'MyMod 1' } } } = {}) {
  return {
    getState: () => ({
      settings: {
        mods: { installPath: { fallout76: staging } },
        gameMode: {
          discovered: discovered ? { fallout76: { path: 'C:/Games/Fallout76' } } : {},
        },
      },
      persistent: { mods: { fallout76: mods } },
    }),
    awaitUI: async () => {},
    store: { dispatch: (action) => dispatched.push(action) },
  };
}

// A migration that never settles is the bug this guards: the old implementation
// built promises whose executor never called resolve. Racing a timer turns a hang
// into a failing test instead of a test run that never finishes.
function withTimeout(promise, ms = 2000) {
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error(`migrate200 did not settle within ${ms}ms`)), ms);
    }),
  ]);
}

test('migrate200 records ba2archives and settles', async () => {
  await withTimeout(migrate200(makeApi(), '1.9.0'));

  assert.deepEqual(dispatched.map((action) => action.key), ['ba2archives']);
  assert.equal(dispatched[0].type, 'SET_MOD_ATTRIBUTE');
  assert.equal(dispatched[0].modId, 'm1');
  // Relative to the mod folder, which is where Data/ puts it.
  assert.deepEqual(dispatched[0].value, ['MyMod.ba2', 'Archives\\Nested.ba2']);
});

test('migrate200 skips a mod whose folder cannot be walked and still migrates the rest', async () => {
  failWalkFor = 'Broken';
  const api = makeApi({
    mods: {
      broken: { id: 'broken', installationPath: 'Broken' },
      fine: { id: 'fine', installationPath: 'Fine' },
    },
  });

  await withTimeout(migrate200(api, '1.0.0'));

  assert.equal(walked.length, 2);
  assert.deepEqual(dispatched.map((action) => action.modId), ['fine']);
});

test('migrate200 does nothing on versions that already have the attribute', async () => {
  await withTimeout(migrate200(makeApi(), '2.0.0'));

  assert.deepEqual(walked, []);
  assert.deepEqual(dispatched, []);
});

// A staged mod: the files it has on disk, relative to its own folder.
function writeStaged(modFolder, files) {
  for (const file of files) {
    const target = path.join(staging, modFolder, file);
    nodeFs.mkdirSync(path.dirname(target), { recursive: true });
    const data = file.toLowerCase().endsWith('.swf')
      ? makeSwf({ classNames: HUDTOOLS_CLASSES })
      : 'x';
    nodeFs.writeFileSync(target, data);
  }
}

function makeDllApi(mods) {
  const notifications = [];
  const api = {
    getState: () => ({
      settings: { mods: { installPath: { fallout76: staging } } },
      persistent: { mods: { fallout76: mods } },
    }),
    awaitUI: async () => {},
    store: { dispatch: (action) => dispatched.push(action) },
    sendNotification: (notification) => notifications.push(notification),
  };
  return { api, notifications };
}

test('migrateDllMods switches a mod with a root DLL to the game-folder type', async () => {
  writeStaged('XSCAL', ['dxgi.dll', 'xscal.ini']);
  const { api, notifications } = makeDllApi({
    xscal: { id: 'xscal', installationPath: 'XSCAL', attributes: { name: 'XSCAL' } },
  });

  await migrateDllMods(api, '2.4.0');

  assert.deepEqual(dispatched.map((action) => action.type),
    ['SET_MOD_TYPE', 'SET_MOD_ATTRIBUTE']);
  assert.equal(dispatched[0].modId, 'xscal');
  assert.equal(dispatched[0].modType, 'fallout76-root');
  assert.deepEqual(dispatched[1].value, ['dxgi.dll']);
  // The user has to deploy for the file to move out of Data/.
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /^Moved to the game folder: XSCAL\./);
  assert.match(notifications[0].message, /Deploy to apply/);
});

test('migrateDllMods finds a DLL inside a packaging wrapper folder', async () => {
  // How the mod was packaged: the installer strips that single folder, which is
  // what would put the DLL at the game root.
  writeStaged('Wrapped', ['XSCAL/dxgi.dll', 'XSCAL/xscal.ini']);
  const { api } = makeDllApi({
    wrapped: { id: 'wrapped', installationPath: 'Wrapped' },
  });

  await migrateDllMods(api, '2.4.0');

  assert.equal(dispatched[0].type, 'SET_MOD_TYPE');
  assert.deepEqual(dispatched[1].value, ['dxgi.dll']);
});

test('migrateDllMods leaves Data mods alone', async () => {
  writeStaged('Plain', ['Mod.ba2', 'config.ini', 'F4SE/Plugins/tool.dll']);
  const { api, notifications } = makeDllApi({
    plain: { id: 'plain', installationPath: 'Plain' },
  });

  await migrateDllMods(api, '2.4.0');

  assert.deepEqual(dispatched, []);
  assert.deepEqual(notifications, []);
});

test('migrateDllMods skips mods that already have the game-folder type', async () => {
  writeStaged('XSCAL', ['dxgi.dll']);
  const { api, notifications } = makeDllApi({
    xscal: { id: 'xscal', installationPath: 'XSCAL', type: 'fallout76-root' },
  });

  await migrateDllMods(api, '2.4.0');

  assert.deepEqual(dispatched, []);
  assert.deepEqual(notifications, []);
});

test('migrateDllMods does nothing on versions that know about DLL mods', async () => {
  writeStaged('XSCAL', ['dxgi.dll']);
  const { api } = makeDllApi({
    xscal: { id: 'xscal', installationPath: 'XSCAL' },
  });

  await migrateDllMods(api, '2.5.0');

  assert.deepEqual(dispatched, []);
});

test('migrateDllMods settles when the staging folder is gone', async () => {
  const { api } = makeDllApi({
    missing: { id: 'missing', installationPath: 'Gone' },
    nopath: { id: 'nopath' },
  });

  await migrateDllMods(api, '2.4.0');

  assert.deepEqual(dispatched, []);
});

test('migrateDllMods does nothing when there is no managed install to migrate', async () => {
  const { api } = makeDllApi({});

  await migrateDllMods(api, '2.4.0');

  assert.deepEqual(dispatched, []);
});

test('migrate200 does nothing when there is no managed install to migrate', async () => {
  await withTimeout(migrate200(makeApi({ discovered: false }), '1.9.0'));
  await withTimeout(migrate200(makeApi({ mods: {} }), '1.9.0'));

  assert.deepEqual(walked, []);
});

test('migrateHudWidgets records the widget names of staged archives', async () => {
  // The archive lives in a subfolder, as some mods package it; the staging folder is
  // the only place the names can be read from for an existing install.
  writeGnrlArchive(path.join(staging, 'HUD Mod', 'Archives', 'HUDCondition.ba2'), [
    { path: 'interface/HUDCondition.swf', data: makeSwf({ classNames: HUDTOOLS_CLASSES }) },
    { path: 'interface/hudmenu.swf', data: Buffer.from('swf') },
    // A game interface SWF with only the shared prerequisites is not a widget.
    { path: 'interface/GameInterface.swf', data: makeSwf({
      classNames: HUDTOOLS_CLASSES.filter((name) => name !== 'SharedHUDTools'),
    }) },
    { path: 'meshes/hud.nif', data: Buffer.from('nif') },
  ]);
  const { api } = makeDllApi({ hud: { id: 'hud', installationPath: 'HUD Mod' } });

  await migrateHudWidgets(api, '2.5.0');

  assert.deepEqual(dispatched.map((action) =>
    [action.type, action.modId, action.key, action.value]), [
    ['SET_MOD_ATTRIBUTE', 'hud', 'hudwidgets', ['HUDCondition']],
  ]);
});

test('migrateHudWidgets records HUD widgets shipped as loose files', async () => {
  writeStaged('Loose HUD', ['interface/76RadioHud.swf', 'interface/hudmenu.swf']);
  const { api } = makeDllApi({ loose: { id: 'loose', installationPath: 'Loose HUD' } });

  await migrateHudWidgets(api, '2.5.0');

  // The widget is loose in the staging folder, and HUDMenu belongs to the loader.
  assert.deepEqual(dispatched.map((action) =>
    [action.type, action.modId, action.key, action.value]), [
    ['SET_MOD_ATTRIBUTE', 'loose', 'hudwidgets', ['76RadioHud']],
  ]);
});

test('migrateHudWidgets skips a mod that deploys into the game folder', async () => {
  writeStaged('XSCAL', ['dxgi.dll']);
  writeGnrlArchive(path.join(staging, 'XSCAL', 'HUDCondition.ba2'), [
    { path: 'interface/HUDCondition.swf', data: Buffer.from('swf') },
  ]);
  const { api } = makeDllApi({ xscal: { id: 'xscal', installationPath: 'XSCAL' } });

  await migrateHudWidgets(api, '2.5.0');

  // The game loads neither archives nor their HUD widgets from the game folder.
  assert.deepEqual(dispatched, []);
});

test('migrateHudWidgets skips mods that already carry the attribute', async () => {
  writeGnrlArchive(path.join(staging, 'Known', 'HUD.ba2'), [
    { path: 'interface/OldWidget.swf', data: Buffer.from('swf') },
  ]);
  const { api } = makeDllApi({
    known: {
      id: 'known',
      installationPath: 'Known',
      attributes: { hudwidgets: ['OldWidget'] },
    },
  });

  await migrateHudWidgets(api, '2.5.0');

  assert.deepEqual(dispatched, []);
});

test('migrateHudWidgets records a HUDModLoader build that requires a HUDMenu host', async () => {
  writeGnrlArchive(path.join(staging, 'Auto Team', 'AutoCasualTeam.ba2'), [
    {
      path: 'interface/AutoCasualTeam.swf',
      data: makeSwf({
        classNames: ['AutoCasualTeam', 'Shared.AS3.Data.BSUIDataManager'],
        stringLiterals: ['requires-HUDMenu-host!'],
      }),
    },
  ]);
  const { api } = makeDllApi({ auto: { id: 'auto', installationPath: 'Auto Team' } });

  await migrateHudWidgets(api, '2.6.0');

  assert.deepEqual(dispatched.map((action) =>
    [action.type, action.modId, action.key, action.value]), [
    ['SET_MOD_ATTRIBUTE', 'auto', 'hudwidgets', ['AutoCasualTeam']],
  ]);
});

test('migrateHudWidgets does nothing on versions that already record widgets', async () => {
  writeGnrlArchive(path.join(staging, 'HUD Mod', 'HUDCondition.ba2'), [
    { path: 'interface/HUDCondition.swf', data: Buffer.from('swf') },
  ]);
  const { api } = makeDllApi({ hud: { id: 'hud', installationPath: 'HUD Mod' } });

  await migrateHudWidgets(api, '2.6.1');

  assert.deepEqual(dispatched, []);
});

test('migrateHudWidgets leaves a mod with an unreadable archive unrecorded', async () => {
  const broken = path.join(staging, 'Broken', 'Broken.ba2');
  nodeFs.mkdirSync(path.dirname(broken), { recursive: true });
  nodeFs.writeFileSync(broken, Buffer.alloc(64, 0));
  const { api } = makeDllApi({ broken: { id: 'broken', installationPath: 'Broken' } });

  await migrateHudWidgets(api, '2.5.0');

  assert.deepEqual(dispatched, []);
});

// A staged map book: the XML file of a book, with the pages it holds.
function writeMapBook(modFolder, file, pages) {
  const target = path.join(staging, modFolder, file);
  nodeFs.mkdirSync(path.dirname(target), { recursive: true });
  const maps = [];
  for (let page = 1; page <= pages; page += 1) {
    maps.push(`  <Map Page="${page}"><Texture>Map${page}.dds</Texture></Map>`);
  }
  nodeFs.writeFileSync(target,
    `<UniMap>\n <MapBook>\n${maps.join('\n')}\n </MapBook>\n</UniMap>\n`, 'utf8');
}

test('migrateUnimapBooks records the map books of an installed mod', async () => {
  writeMapBook('Map Mod', 'UniMap_MapBooks/MyMap.xml', 2);
  stagedFiles = ['UniMap_MapBooks/MyMap.xml'];
  const { api } = makeDllApi({ mapmod: { id: 'mapmod', installationPath: 'Map Mod' } });

  await migrateUnimapBooks(api, '2.5.0');

  assert.deepEqual(dispatched.map((action) =>
    [action.type, action.modId, action.key, action.value]), [
    ['SET_MOD_ATTRIBUTE', 'mapmod', 'unimapbooks', [{ name: 'MyMap.xml', pages: 2 }]],
  ]);
});

test('migrateUnimapBooks finds a book the mod shipped under a Data folder', async () => {
  writeMapBook('Map Mod', 'Data/UniMap_MapBooks/MyMap.xml', 3);
  stagedFiles = ['Data/UniMap_MapBooks/MyMap.xml'];
  const { api } = makeDllApi({ mapmod: { id: 'mapmod', installationPath: 'Map Mod' } });

  await migrateUnimapBooks(api, '2.5.0');

  assert.deepEqual(dispatched[0].value, [{ name: 'MyMap.xml', pages: 3 }]);
});

test('migrateUnimapBooks ignores files outside the UniMap_MapBooks folder', async () => {
  writeMapBook('Map Mod', 'textures/Map.xml', 1);
  stagedFiles = ['textures/Map.xml'];
  const { api } = makeDllApi({ mapmod: { id: 'mapmod', installationPath: 'Map Mod' } });

  await migrateUnimapBooks(api, '2.5.0');

  assert.deepEqual(dispatched, []);
});

test('migrateUnimapBooks skips a mod that deploys into the game folder', async () => {
  writeStaged('XSCAL', ['dxgi.dll']);
  writeMapBook('XSCAL', 'UniMap_MapBooks/MyMap.xml', 1);
  stagedFiles = ['UniMap_MapBooks/MyMap.xml'];
  const { api } = makeDllApi({ xscal: { id: 'xscal', installationPath: 'XSCAL' } });

  await migrateUnimapBooks(api, '2.5.0');

  // The game loads neither archives nor their map books from the game folder.
  assert.deepEqual(dispatched, []);
});

test('migrateUnimapBooks skips mods that already carry the attribute', async () => {
  writeMapBook('Known', 'UniMap_MapBooks/MyMap.xml', 1);
  stagedFiles = ['UniMap_MapBooks/MyMap.xml'];
  const { api } = makeDllApi({
    known: {
      id: 'known',
      installationPath: 'Known',
      attributes: { unimapbooks: [{ name: 'MyMap.xml', pages: 1 }] },
    },
  });

  await migrateUnimapBooks(api, '2.5.0');

  assert.deepEqual(dispatched, []);
});

test('migrateUnimapBooks does nothing on versions that already record books', async () => {
  writeMapBook('Map Mod', 'UniMap_MapBooks/MyMap.xml', 1);
  stagedFiles = ['UniMap_MapBooks/MyMap.xml'];
  const { api } = makeDllApi({ mapmod: { id: 'mapmod', installationPath: 'Map Mod' } });

  await migrateUnimapBooks(api, '2.6.0');

  assert.deepEqual(dispatched, []);
});
