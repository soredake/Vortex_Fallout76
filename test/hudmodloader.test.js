'use strict';

// Tests for the HUDModLoader integration (Data/hudmodloader.ini).
//
// The widget names come from the mods' own interface SWFs, loose in the mod archive
// or inside a .ba2, so most cases build a mod with the `hudwidgets` attribute the
// installer records, and the installer cases read a real archive fixture or a loose
// file. Everything runs in plain Node: index.js is loaded with stubbed Vortex
// modules (test/helpers) and the game folder is a temporary directory.

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');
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
// The shared prerequisites, which most of the game's own interface SWFs contain.
const PREREQUISITE_CLASSES = HUDTOOLS_CLASSES.filter((name) => name !== 'SharedHUDTools');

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

test('widgetNamesFromEntries leaves Text Chat its own SWFs', () => {
  // Text Chat is the mod that reads hudModList, so it is the host HUDModLoader plugs
  // into, never one of its widgets. A line for its own SWF would make the loader load
  // Text Chat as a child of itself.
  assert.deepEqual(hud.widgetNamesFromEntries([
    'interface/TextChat.swf',
    'interface/TextChatMenu.swf',
    'interface/HUDCondition.swf',
  ]), ['HUDCondition']);
});

test('widgetNamesFromArchive ignores every archive Text Chat ships', () => {
  // ChatMod.ba2 holds a HUDTools-looking SWF and the game's hudmenu replacement; none
  // of it is a hudmodloader.ini line.
  const archive = writeGnrlArchive(path.join(gamePath, 'ChatMod.ba2'), [
    { path: 'interface/TextChat.swf', data: makeSwf({ classNames: HUDTOOLS_CLASSES }) },
    { path: 'interface/hudmenu.swf', data: makeSwf({ classNames: HUDTOOLS_CLASSES }) },
  ]);

  assert.deepEqual(hud.widgetNamesFromArchive(archive), []);
});

test('an install of Text Chat records no HUD widgets', async () => {
  const extractPath = path.join(gamePath, 'extract');
  writeGnrlArchive(path.join(extractPath, 'ChatMod.ba2'), [
    { path: 'interface/TextChat.swf', data: makeSwf({ classNames: HUDTOOLS_CLASSES }) },
    { path: 'interface/hudmenu.swf', data: makeSwf({ classNames: HUDTOOLS_CLASSES }) },
  ]);
  const api = makeApi(installState());

  const result = await installAndRegisterArchives(['ChatMod.ba2'], extractPath,
    GAME_ID, undefined, undefined, false, 'C:/downloads/TextChat.7z', undefined, api);

  const keys = result.instructions
    .filter((instruction) => instruction.type === 'attribute')
    .map((instruction) => instruction.key);
  assert.deepEqual(keys, ['ba2archives']);
});

test('widgetNamesFromEntries excludes mapmenu, a game interface replacement', () => {
  assert.deepEqual(hud.widgetNamesFromEntries([
    'interface/mapmenu.swf',
    'interface/HUDCondition.swf',
  ]), ['HUDCondition']);
});

test('hudWidgetsOf ignores mapmenu from an attribute saved by an older version', () => {
  assert.deepEqual(hud.hudWidgetsOf(modWithWidgets(['mapmenu', 'MapMenu.swf', 'HUDCondition'])),
    ['HUDCondition']);
});

test('hudWidgetsOf ignores Text Chat SWFs saved by an older version', () => {
  assert.deepEqual(hud.hudWidgetsOf(modWithWidgets(
    ['TextChat', 'TextChat.swf', 'TextChatMenu', 'HUDCondition'])), ['HUDCondition']);
});

test('widgetNamesFromEntries drops a widget listed twice', () => {
  assert.deepEqual(hud.widgetNamesFromEntries([
    'interface/BuffsMeter.swf',
    'Interface/BuffsMeter.SWF',
  ]), ['BuffsMeter']);
});

test('widgetNamesFromEntries drops the extension, whatever its case', () => {
  assert.deepEqual(hud.widgetNamesFromEntries([
    'interface/76RadioHud.SWF',
    'interface/Other.Swf',
  ]), ['76RadioHud', 'Other']);
});

test('widgetNamesFromArchive reads a real archive and reports a bad one as empty', () => {
  const archive = writeGnrlArchive(path.join(gamePath, 'HUD Condition.ba2'), [
    { path: 'interface/HUDCondition.swf', data: makeSwf({ classNames: HUDTOOLS_CLASSES }) },
    { path: 'interface/hudmenu.swf', data: Buffer.from('swf') },
    // A game interface SWF has the shared prerequisites but is not a HUDTools widget.
    { path: 'interface/GameInterface.swf', data: makeSwf({ classNames: PREREQUISITE_CLASSES }) },
  ]);
  assert.deepEqual(hud.widgetNamesFromArchive(archive), ['HUDCondition']);

  const bogus = path.join(gamePath, 'renamed.ba2');
  nodeFs.writeFileSync(bogus, Buffer.alloc(64, 0x41));
  assert.deepEqual(hud.widgetNamesFromArchive(bogus), []);
});

test('widgetNamesFromArchive recognizes a HUDModLoader build that requires a HUDMenu host', () => {
  const archive = writeGnrlArchive(path.join(gamePath, 'AutoCasualTeam.ba2'), [
    {
      path: 'interface/AutoCasualTeam.swf',
      data: makeSwf({
        classNames: ['AutoCasualTeam', 'Shared.AS3.Data.BSUIDataManager'],
        stringLiterals: ['requires-HUDMenu-host!'],
      }),
    },
  ]);

  assert.deepEqual(hud.widgetNamesFromArchive(archive), ['AutoCasualTeam']);
});

// ---------------------------------------------------------------------------
// Editing the file
// ---------------------------------------------------------------------------

test('addHudLines adds a missing name and keeps CRLF and the trailing newline', () => {
  const result = hud.addHudLines(SHIPPED_INI, ['HUDEditor']);

  assert.deepEqual(result.added, ['HUDEditor']);
  assert.equal(result.content, SHIPPED_INI + 'HUDEditor\r\n');
});

test('addHudLines does not duplicate an entry, with or without the .swf extension', () => {
  const result = hud.addHudLines('buffs meter\r\n', ['BuffsMeter']);

  assert.deepEqual(result.added, []);
  // Nothing changed means the very same string, so the file is not rewritten.
  assert.equal(result.content, 'buffs meter\r\n');

  // The other way round: a shipped line that has the extension, a name without it.
  const reverse = hud.addHudLines('BuffsMeter.swf\r\n', ['BuffsMeter']);
  assert.deepEqual(reverse.added, []);
  assert.equal(reverse.content, 'BuffsMeter.swf\r\n');
});

test('addHudLines keeps LF files LF, a BOM, and lone names', () => {
  assert.equal(hud.addHudLines('BuffsMeter\n', ['HUDEditor']).content,
    'BuffsMeter\nHUDEditor\n');
  assert.equal(hud.addHudLines('\uFEFFBuffsMeter\r\n', ['HUDEditor']).content,
    '\uFEFFBuffsMeter\r\nHUDEditor\r\n');
  assert.equal(hud.addHudLines('', ['BuffsMeter']).content, 'BuffsMeter');
});

test('addHudLines keeps lone carriage returns as line endings', () => {
  // Old-Mac-style files: every line ends with a bare CR, and it has to be kept.
  const result = hud.addHudLines('BuffsMeter\rHUDCondition.swf\r', ['HUDEditor']);

  assert.deepEqual(result.added, ['HUDEditor']);
  assert.equal(result.content, 'BuffsMeter\rHUDCondition.swf\rHUDEditor\r');
});

test('removeHudLines removes only the named entry, extension or not', () => {
  const result = hud.removeHudLines(SHIPPED_INI, ['HUDCondition.swf']);

  assert.deepEqual(result.removed, ['HUDCondition']);
  assert.equal(result.content,
    'BuffsMeter\r\nEventNotifications\r\nManualWidget\r\n');
});

test('removeHudLines leaves an absent entry and the file alone', () => {
  const result = hud.removeHudLines(SHIPPED_INI, ['HUDEditor.swf']);

  assert.deepEqual(result.removed, []);
  assert.equal(result.content, SHIPPED_INI);
});

test('reconcileHudLines adds enabled mods and drops uninstalled ones', () => {
  const result = hud.reconcileHudLines('HUDCondition\r\nManualWidget\r\n',
    ['HUDEditor'], ['HUDCondition.swf']);

  assert.deepEqual(result.added, ['HUDEditor']);
  assert.deepEqual(result.removed, ['HUDCondition']);
  assert.equal(result.content, 'ManualWidget\r\nHUDEditor\r\n');
});

test('reconcileHudLines keeps a pruned name a reinstalled mod needs again', () => {
  const result = hud.reconcileHudLines('ManualWidget\r\n',
    ['HUDCondition'], ['HUDCondition.swf']);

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
    // The shipped line is `HUDCondition`, without the extension.
    mods: { condition: modWithWidgets(['HUDCondition.swf']) },
    modState: { condition: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(readIni(), SHIPPED_INI);
});

test('update removes the line of a disabled mod and leaves unknown names alone', async () => {
  writeIni('BuffsMeter\r\nHUDEditor\r\nManualWidget\r\n');
  const state = makeState({
    mods: { editor: modWithWidgets(['HUDEditor.swf']) },
    // `ghost` has a modState entry but no mod record anymore.
    modState: { editor: { enabled: false }, ghost: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  // HUDEditor is installed but disabled, so it is not deployed; BuffsMeter and the
  // hand-written ManualWidget belong to no installed mod and are left alone.
  assert.equal(readIni(), 'BuffsMeter\r\nManualWidget\r\n');
});

test('update never creates a missing hudmodloader.ini', async () => {
  const state = makeState({
    mods: { editor: modWithWidgets(['HUDEditor.swf']) },
    modState: { editor: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(nodeFs.existsSync(INI_PATH()), false);
});

test('update ignores profiles of other games', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { editor: modWithWidgets(['HUDEditor.swf']) },
    modState: { editor: { enabled: true } },
    profileGameId: 'skyrimse',
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(readIni(), SHIPPED_INI);
});

test('update removes a stale mapmenu line left by an older widget scan', async () => {
  writeIni('MapMenu.swf\r\nManualWidget\r\n');
  const state = makeState({
    mods: { unimap: modWithWidgets(['mapmenu']) },
    modState: { unimap: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(readIni(), 'ManualWidget\r\n');
});

test('update removes a stale TextChat line left by an older widget scan', async () => {
  // An earlier version listed Text Chat's own SWF because it embeds the HUDTools
  // classes, which makes HUDModLoader load the mod that is supposed to host it.
  writeIni('TextChat.swf\r\nManualWidget\r\n');
  const state = makeState({
    mods: { textchat: modWithWidgets(['TextChat']) },
    modState: { textchat: { enabled: true } },
  });

  await hud.updateHudModLoaderIni(makeApi(state));

  assert.equal(readIni(), 'ManualWidget\r\n');
});

test('uninstall removes the line, and a later deployment cannot bring it back', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { condition: modWithWidgets(['HUDCondition.swf']) },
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
    mods: { condition: modWithWidgets(['HUDCondition.swf']) },
    modState: { condition: { enabled: true } },
  });
  const api = makeApi(state);

  hud.captureHudLinesForRemoval(api, GAME_ID, ['condition'], { willBeReplaced: true });

  assert.deepEqual(hud.getPrunedHudLines(state), []);
});

test('reinstalling the mod adds its line back', async () => {
  writeIni(SHIPPED_INI);
  const state = makeState({
    mods: { condition: modWithWidgets(['HUDCondition.swf']) },
    modState: { condition: { enabled: true } },
  });
  const api = makeApi(state);

  hud.captureHudLinesForRemoval(api, GAME_ID, ['condition'], {});
  delete state.persistent.mods[GAME_ID].condition;
  delete state.persistent.profiles.profile1.modState.condition;
  await hud.updateHudModLoaderIni(api);
  assert.equal(readIni().includes('HUDCondition'), false);

  state.persistent.mods[GAME_ID].condition = modWithWidgets(['HUDCondition.swf']);
  state.persistent.profiles.profile1.modState.condition = { enabled: true };
  await hud.updateHudModLoaderIni(api);

  assert.equal(readIni().includes('HUDCondition\r\n'), true);
});

test('a widget another enabled mod needs is not removed', async () => {
  writeIni('HUDCondition\r\nManualWidget\r\n');
  const state = makeState({
    mods: {
      oldVersion: modWithWidgets(['HUDCondition.swf']),
      newVersion: modWithWidgets(['HUDCondition.swf']),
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
    mods: { condition: modWithWidgets(['HUDCondition.swf']) },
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
    mods: { editor: modWithWidgets(['HUDEditor.swf']) },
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
    { path: 'interface/HUDCondition.swf', data: makeSwf({ classNames: HUDTOOLS_CLASSES }) },
    { path: 'interface/hudmenu.swf', data: Buffer.from('swf') },
    { path: 'interface/mapmenu.swf', data: Buffer.from('swf') },
    { path: 'interface/GameInterface.swf', data: makeSwf({ classNames: PREREQUISITE_CLASSES }) },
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

test('an install records HUD widgets shipped as loose files in the mod archive', async () => {
  const extractPath = path.join(gamePath, 'extract');
  nodeFs.mkdirSync(path.join(extractPath, 'interface'), { recursive: true });
  nodeFs.writeFileSync(path.join(extractPath, 'interface', '76RadioHud.swf'),
    makeSwf({ classNames: HUDTOOLS_CLASSES }));
  nodeFs.writeFileSync(path.join(extractPath, 'interface', 'hudmenu.swf'), 'swf');
  nodeFs.writeFileSync(path.join(extractPath, 'interface', 'GameInterface.swf'),
    makeSwf({ classNames: PREREQUISITE_CLASSES }));
  const api = makeApi(installState());

  const result = await installAndRegisterArchives(
    ['interface/76RadioHud.swf', 'interface/hudmenu.swf', 'interface/GameInterface.swf'],
    extractPath,
    GAME_ID, undefined, undefined, false, 'C:/downloads/76RadioHud.zip', undefined, api);

  // The widget is loose in the .zip, the loader's own HUDMenu is not a widget, and a
  // game interface SWF with only the shared prerequisites is not one either.
  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  assert.deepEqual(attributes, [
    { type: 'attribute', key: 'hudwidgets', value: ['76RadioHud'] },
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
