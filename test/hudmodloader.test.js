'use strict';

// Tests for the HUDModLoader integration (Data/hudmodloader.ini).
//
// The widget names come from the mods' own .ba2 archives, so most cases build a
// mod with the `hudwidgets` attribute the installer records, and the two installer
// cases read a real archive fixture. Everything runs in plain Node: index.js is
// loaded with stubbed Vortex modules (test/helpers) and the game folder is a
// temporary directory.

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');
const { writeGnrlArchive } = require('./helpers/ba2-fixture');

const stub = install();
// The extension updates the list for the active profile.
stub.modules['vortex-api'].selectors.activeProfileId = () => 'profile1';

const hud = require(path.join(__dirname, '..', 'lib', 'hudmodloader.js'));
const { installAndRegisterArchives } = require(path.join(__dirname, '..', 'lib', 'installer.js'));
const {
  GAME_ID,
  SETTING_HUDMODLOADER_PRUNED,
  SET_HUDMODLOADER_PRUNED,
} = require(path.join(__dirname, '..', 'lib', 'game.js'));

test.after(() => stub.restore());

let gamePath;

test.beforeEach(() => {
  gamePath = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-hud-'));
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
});

test.afterEach(() => {
  nodeFs.rmSync(gamePath, { recursive: true, force: true });
});

const INI_PATH = () => path.join(gamePath, 'Data', 'hudmodloader.ini');

// What HUDModLoader ships: one line per supported mod, installed or not, plus a
// hand-written line the extension knows nothing about.
const SHIPPED_INI = [
  'BuffsMeter',
  'EventNotifications',
  'HUDCondition',
  'ManualWidget',
].join('\r\n') + '\r\n';

function writeIni(content) {
  nodeFs.writeFileSync(INI_PATH(), content, 'utf8');
}

function readIni() {
  return nodeFs.readFileSync(INI_PATH(), 'utf8');
}

function modWithWidgets(widgets) {
  return { installationPath: 'staging folder', attributes: { hudwidgets: widgets } };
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

// Minimal fake of the Vortex api: state, the one action the extension dispatches,
// and notifications. The dispatch mirrors the settings reducer.
function makeApi(state, notifications = []) {
  return {
    notifications,
    store: {
      getState: () => state,
      dispatch: (action) => {
        if (action.type !== SET_HUDMODLOADER_PRUNED) return;
        state.settings[GAME_ID] = {
          ...state.settings[GAME_ID],
          [SETTING_HUDMODLOADER_PRUNED]: action.payload,
        };
      },
    },
    sendNotification: (notification) => notifications.push(notification),
  };
}

// ---------------------------------------------------------------------------
// Which lines an archive provides
// ---------------------------------------------------------------------------

test('widgetNamesFromEntries maps interface SWFs to their line names', () => {
  assert.deepEqual(hud.widgetNamesFromEntries([
    'interface/FCMChatWidget.swf',
    'interface\\HUDCondition.swf',
    'meshes/architecture/house.nif',
    'textures/foo.dds',
  ]), ['FCMChatWidget', 'HUDCondition']);
});

test('widgetNamesFromEntries ignores SWFs the loader cannot resolve by name', () => {
  assert.deepEqual(hud.widgetNamesFromEntries([
    'interface/subfolder/Widget.swf',
    'Interface/',
    'interface/readme.txt',
    'interface/.swf',
  ]), []);
});

test('widgetNamesFromEntries leaves the HUD framework itself out', () => {
  // These are the loader, its modder utilities, the game's HUD menu, and the chat
  // loader. A line for one would make HUDModLoader load the framework as a child.
  assert.deepEqual(hud.widgetNamesFromEntries([
    'interface/hudmodloader.swf',
    'interface/HUDTools.swf',
    'interface/HUDMenu.swf',
    'interface/ChatMod.swf',
  ]), []);
});

test('widgetNamesFromEntries drops a widget listed twice', () => {
  assert.deepEqual(hud.widgetNamesFromEntries([
    'interface/BuffsMeter.swf',
    'Interface/BuffsMeter.SWF',
  ]), ['BuffsMeter']);
});

test('widgetNamesFromArchive reads a real archive and reports a bad one as empty', () => {
  const archive = writeGnrlArchive(path.join(gamePath, 'HUD Condition.ba2'), [
    { path: 'interface/HUDCondition.swf', data: Buffer.from('swf') },
    { path: 'interface/hudmenu.swf', data: Buffer.from('swf') },
  ]);
  assert.deepEqual(hud.widgetNamesFromArchive(archive), ['HUDCondition']);

  const bogus = path.join(gamePath, 'renamed.ba2');
  nodeFs.writeFileSync(bogus, Buffer.alloc(64, 0x41));
  assert.deepEqual(hud.widgetNamesFromArchive(bogus), []);
});

// ---------------------------------------------------------------------------
// Editing the file
// ---------------------------------------------------------------------------

test('addHudLines adds a missing name and keeps CRLF and the trailing newline', () => {
  const result = hud.addHudLines(SHIPPED_INI, ['HUDEditor']);

  assert.deepEqual(result.added, ['HUDEditor']);
  assert.equal(result.content, SHIPPED_INI + 'HUDEditor\r\n');
});

test('addHudLines does not duplicate an entry, whatever its spelling', () => {
  const result = hud.addHudLines('buffs meter\r\n', ['BuffsMeter']);

  assert.deepEqual(result.added, []);
  // Nothing changed means the very same string, so the file is not rewritten.
  assert.equal(result.content, 'buffs meter\r\n');
});

test('addHudLines keeps LF files LF, a BOM, and lone names', () => {
  assert.equal(hud.addHudLines('BuffsMeter\n', ['HUDEditor']).content,
    'BuffsMeter\nHUDEditor\n');
  assert.equal(hud.addHudLines('\uFEFFBuffsMeter\r\n', ['HUDEditor']).content,
    '\uFEFFBuffsMeter\r\nHUDEditor\r\n');
  assert.equal(hud.addHudLines('', ['BuffsMeter']).content, 'BuffsMeter');
});

test('removeHudLines removes only the named entry', () => {
  const result = hud.removeHudLines(SHIPPED_INI, ['HUDCondition']);

  assert.deepEqual(result.removed, ['HUDCondition']);
  assert.equal(result.content,
    'BuffsMeter\r\nEventNotifications\r\nManualWidget\r\n');
});

test('removeHudLines leaves an absent entry and the file alone', () => {
  const result = hud.removeHudLines(SHIPPED_INI, ['HUDEditor']);

  assert.deepEqual(result.removed, []);
  assert.equal(result.content, SHIPPED_INI);
});

test('reconcileHudLines adds enabled mods and drops uninstalled ones', () => {
  const result = hud.reconcileHudLines('HUDCondition\r\nManualWidget\r\n',
    ['HUDEditor'], ['HUDCondition']);

  assert.deepEqual(result.added, ['HUDEditor']);
  assert.deepEqual(result.removed, ['HUDCondition']);
  assert.equal(result.content, 'ManualWidget\r\nHUDEditor\r\n');
});

test('reconcileHudLines keeps a pruned name a reinstalled mod needs again', () => {
  const result = hud.reconcileHudLines('ManualWidget\r\n',
    ['HUDCondition'], ['HUDCondition']);

  assert.deepEqual(result.added, ['HUDCondition']);
  assert.deepEqual(result.removed, []);
  assert.equal(result.content, 'ManualWidget\r\nHUDCondition\r\n');
});

// ---------------------------------------------------------------------------
// Against a real Data/hudmodloader.ini
// ---------------------------------------------------------------------------

test('update adds the widget names of enabled mods', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { editor: modWithWidgets(['HUDEditor']) },
    modState: { editor: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(readIni(), SHIPPED_INI + 'HUDEditor\r\n');
});

test('update does not duplicate a name that is already listed', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { condition: modWithWidgets(['HUDCondition']) },
    modState: { condition: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(readIni(), SHIPPED_INI);
});

test('update leaves disabled mods and stale profile entries alone', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { editor: modWithWidgets(['HUDEditor']) },
    // `ghost` has a modState entry but no mod record anymore.
    modState: { editor: { enabled: false }, ghost: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(readIni(), SHIPPED_INI);
});

test('update never creates a missing hudmodloader.ini', async () => {
  const state = makeState({
    mods: { editor: modWithWidgets(['HUDEditor']) },
    modState: { editor: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(nodeFs.existsSync(INI_PATH()), false);
});

test('update ignores profiles of other games', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { editor: modWithWidgets(['HUDEditor']) },
    modState: { editor: { enabled: true } },
    profileGameId: 'skyrimse',
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(readIni(), SHIPPED_INI);
});

test('uninstall removes the line, and a later deployment cannot bring it back', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { condition: modWithWidgets(['HUDCondition']) },
    modState: { condition: { enabled: true } },
  });
  const api = makeApi(state);

  // Vortex emits will-remove-mods while the mod record still exists.
  hud.captureHudLinesForRemoval(api, GAME_ID, ['condition'], {});
  assert.deepEqual(hud.getPrunedHudLines(state), ['HUDCondition']);

  // The mod is gone afterwards, so the next refresh drops its line.
  delete state.persistent.mods[GAME_ID].condition;
  delete state.persistent.profiles.profile1.modState.condition;
  await hud.updateHudModLoaderIni(api);
  assert.equal(readIni(), 'BuffsMeter\r\nEventNotifications\r\nManualWidget\r\n');

  // A deployment copies HUDModLoader's own hudmodloader.ini back into place.
  writeIni(SHIPPED_INI);
  await hud.updateHudModLoaderIni(api);
  assert.equal(readIni(), 'BuffsMeter\r\nEventNotifications\r\nManualWidget\r\n');
});

test('a replaced mod (update or reinstall) is not pruned', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { condition: modWithWidgets(['HUDCondition']) },
    modState: { condition: { enabled: true } },
  });
  const api = makeApi(state);

  hud.captureHudLinesForRemoval(api, GAME_ID, ['condition'], { willBeReplaced: true });

  assert.deepEqual(hud.getPrunedHudLines(state), []);
});

test('reinstalling the mod adds its line back', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { condition: modWithWidgets(['HUDCondition']) },
    modState: { condition: { enabled: true } },
  });
  const api = makeApi(state);

  hud.captureHudLinesForRemoval(api, GAME_ID, ['condition'], {});
  delete state.persistent.mods[GAME_ID].condition;
  delete state.persistent.profiles.profile1.modState.condition;
  await hud.updateHudModLoaderIni(api);
  assert.equal(readIni().includes('HUDCondition'), false);

  state.persistent.mods[GAME_ID].condition = modWithWidgets(['HUDCondition']);
  state.persistent.profiles.profile1.modState.condition = { enabled: true };
  await hud.updateHudModLoaderIni(api);

  assert.equal(readIni().includes('HUDCondition\r\n'), true);
});

test('a widget another enabled mod needs is not removed', async () => {
  writeIni('HUDCondition\r\nManualWidget\r\n');
  const state = makeState({
    mods: {
      oldVersion: modWithWidgets(['HUDCondition']),
      newVersion: modWithWidgets(['HUDCondition']),
    },
    modState: { oldVersion: { enabled: true }, newVersion: { enabled: true } },
  });
  const api = makeApi(state);

  hud.captureHudLinesForRemoval(api, GAME_ID, ['oldVersion'], {});
  delete state.persistent.mods[GAME_ID].oldVersion;
  delete state.persistent.profiles.profile1.modState.oldVersion;
  await hud.updateHudModLoaderIni(api);

  assert.equal(readIni(), 'HUDCondition\r\nManualWidget\r\n');
});

test('capture ignores other games and unknown mods', async () => {
  const state = makeState({
    mods: { condition: modWithWidgets(['HUDCondition']) },
    modState: { condition: { enabled: true } },
  });
  const api = makeApi(state);

  hud.captureHudLinesForRemoval(api, 'skyrimse', ['condition'], {});
  hud.captureHudLinesForRemoval(api, GAME_ID, ['missing'], {});

  assert.deepEqual(hud.getPrunedHudLines(state), []);
});

test('an unreadable INI is reported as an error notification', async () => {
  // A directory at the INI path is a read error the user can act on, unlike ENOENT.
  nodeFs.mkdirSync(INI_PATH());
  const state = makeState({
    mods: { editor: modWithWidgets(['HUDEditor']) },
    modState: { editor: { enabled: true } },
  });
  const notifications = [];

  await hud.updateHudModLoaderIni(makeApi(state, notifications));

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'error');
  assert.equal(notifications[0].id, 'fallout76-hudmodloader-read-error');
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

test('an install records the HUD widgets its archives provide', async () => {
  const extractPath = path.join(gamePath, 'extract');
  writeGnrlArchive(path.join(extractPath, 'HUDCondition.ba2'), [
    { path: 'interface/HUDCondition.swf', data: Buffer.from('swf') },
    { path: 'interface/hudmenu.swf', data: Buffer.from('swf') },
    { path: 'meshes/hud.nif', data: Buffer.from('nif') },
  ]);
  const api = makeApi(installState());

  const result = await installAndRegisterArchives(['HUDCondition.ba2'], extractPath,
    GAME_ID, undefined, undefined, false, 'C:/downloads/HUDCondition.7z', undefined, api);

  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  assert.deepEqual(attributes, [
    { type: 'attribute', key: 'ba2archives', value: ['HUDCondition.ba2'] },
    { type: 'attribute', key: 'hudwidgets', value: ['HUDCondition'] },
  ]);
});

test('a DLL mod in the game folder records no HUD widgets', async () => {
  const extractPath = path.join(gamePath, 'extract');
  nodeFs.mkdirSync(extractPath, { recursive: true });
  nodeFs.writeFileSync(path.join(extractPath, 'dxgi.dll'), 'dll-bytes');
  writeGnrlArchive(path.join(extractPath, 'HUDCondition.ba2'), [
    { path: 'interface/HUDCondition.swf', data: Buffer.from('swf') },
  ]);
  const api = makeApi(installState());

  const result = await installAndRegisterArchives(['dxgi.dll', 'HUDCondition.ba2'],
    extractPath, GAME_ID, undefined, undefined, false, 'C:/downloads/DLL.7z',
    undefined, api);

  // The game only loads archives from Data/, and this mod deploys next to the exe.
  const keys = result.instructions
    .filter((instruction) => instruction.type === 'attribute')
    .map((instruction) => instruction.key);
  assert.deepEqual(keys, ['rootDlls']);
});
