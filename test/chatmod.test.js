'use strict';

// Tests for the Text Chat integration (Data/configuration/chatmod.ini).
//
// Text Chat (https://www.nexusmods.com/fallout76/mods/151) reads the list of extra
// HUD loaders from [hudModListSettings] in its own config file. HUD Mod Loader
// (https://www.nexusmods.com/fallout76/mods/3144) asks to be added to that list,
// and only works through Text Chat when it is there. The rule under test is the
// one the two mod pages state: with both enabled the list names `hudmodloader`
// exactly once, and without HUD Mod Loader it does not.
//
// The file belongs to Text Chat and the user, so the tests also pin that nothing
// else in it changes: line endings, BOM, the other sections and the other entries
// of the list survive byte for byte.

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
stub.modules['vortex-api'].selectors.activeProfileId = () => 'profile1';

const chatmod = require(path.join(__dirname, '..', 'lib', 'chatmod.js'));
const { GAME_ID } = require(path.join(__dirname, '..', 'lib', 'game.js'));

test.after(() => stub.restore());

let gamePath;

test.beforeEach(() => {
  gamePath = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-chatmod-'));
  nodeFs.mkdirSync(path.join(gamePath, 'Data', 'configuration'), { recursive: true });
});

test.afterEach(() => {
  nodeFs.rmSync(gamePath, { recursive: true, force: true });
});

const INI_PATH = () => path.join(gamePath, 'Data', 'configuration', 'chatmod.ini');

// What Text Chat generates first time it loads: a full config with an empty HUD
// mod list and settings this extension knows nothing about.
const GENERATED_INI = [
  '[General]',
  'fontSize=14',
  'position=20',
  '',
  '[hudModListSettings]',
  'hudModList=',
  '',
  '[Colors]',
  'chatColor=255,255,255',
  '',
].join('\r\n');

function writeIni(content) {
  nodeFs.writeFileSync(INI_PATH(), content, 'utf8');
}

function readIni() {
  return nodeFs.readFileSync(INI_PATH(), 'utf8');
}

function modWith({ modId, archives = [] } = {}) {
  const attributes = {};
  if (modId !== undefined) attributes.modId = modId;
  if (archives.length > 0) attributes.ba2archives = archives;
  return { installationPath: 'staging folder', attributes };
}

const TEXT_CHAT = modWith({ modId: 151, archives: ['ChatMod.ba2'] });
const HUD_LOADER = modWith({ modId: 3144, archives: ['HUDModLoader.ba2'] });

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
    store: { getState: () => state, dispatch: () => {} },
    sendNotification: (notification) => notifications.push(notification),
  };
}

function bothInstalled({ textChat = true, hudLoader = true } = {}) {
  return makeState({
    mods: {
      ...(textChat ? { textChat: TEXT_CHAT } : {}),
      ...(hudLoader ? { hudLoader: HUD_LOADER } : {}),
    },
    modState: {
      ...(textChat ? { textChat: { enabled: true } } : {}),
      ...(hudLoader ? { hudLoader: { enabled: true } } : {}),
    },
  });
}

// HUD Mod Loader is installed - Vortex still has its record - but switched off.
function hudLoaderDisabled() {
  return makeState({
    mods: { textChat: TEXT_CHAT, hudLoader: HUD_LOADER },
    modState: { textChat: { enabled: true }, hudLoader: { enabled: false } },
  });
}

// HUD Mod Loader is installed and on, Text Chat is installed but off.
function textChatDisabled() {
  return makeState({
    mods: { textChat: TEXT_CHAT, hudLoader: HUD_LOADER },
    modState: { textChat: { enabled: false }, hudLoader: { enabled: true } },
  });
}

function deployArchive(name) {
  nodeFs.writeFileSync(path.join(gamePath, 'Data', name), '');
}

// ---------------------------------------------------------------------------
// The hudModList value
// ---------------------------------------------------------------------------

test('parseHudModList splits on commas and trims every entry', () => {
  assert.deepEqual(chatmod.parseHudModList('FCMChatWidget, hudmodloader '),
    ['FCMChatWidget', 'hudmodloader']);
  assert.deepEqual(chatmod.parseHudModList(''), []);
  assert.deepEqual(chatmod.parseHudModList(undefined), []);
});

test('adding hudmodloader fills an empty list with the bare name', () => {
  const result = chatmod.addHudmodloader(GENERATED_INI);

  assert.equal(result.added, true);
  assert.ok(result.content.includes('[hudModListSettings]\r\nhudModList=hudmodloader\r\n'));
});

test('adding hudmodloader appends to a populated list instead of replacing it', () => {
  const content = GENERATED_INI.replace('hudModList=', 'hudModList=FCMChatWidget');
  const result = chatmod.addHudmodloader(content);

  assert.equal(result.added, true);
  assert.ok(result.content.includes('hudModList=FCMChatWidget,hudmodloader\r\n'));
});

test('an existing hudmodloader entry is never duplicated', () => {
  for (const value of ['hudmodloader', 'HUDModLoader', 'FCMChatWidget,hudmodloader',
    'FCMChatWidget, hudmodloader ']) {
    const content = GENERATED_INI.replace('hudModList=', `hudModList=${value}`);
    const result = chatmod.addHudmodloader(content);

    assert.equal(result.added, false, `${value} was added a second time`);
    assert.equal(result.content, content, `${value} was rewritten`);
  }
});

test('removing hudmodloader keeps the other entries and the key', () => {
  const content = GENERATED_INI.replace('hudModList=',
    'hudModList=FCMChatWidget,hudmodloader,OtherWidget');
  const result = chatmod.removeHudmodloader(content);

  assert.equal(result.removed, true);
  assert.ok(result.content.includes('hudModList=FCMChatWidget,OtherWidget\r\n'));
});

test('removing the only entry leaves hudModList empty instead of dropping it', () => {
  const content = GENERATED_INI.replace('hudModList=', 'hudModList=hudmodloader');
  const result = chatmod.removeHudmodloader(content);

  assert.equal(result.removed, true);
  // The key stays: Text Chat regenerates the file anyway, and an absent key is a
  // different thing from an empty list.
  assert.ok(result.content.includes('[hudModListSettings]\r\nhudModList=\r\n'));
});

test('a file without hudmodloader is left untouched when removing', () => {
  const content = GENERATED_INI.replace('hudModList=',
    'hudModList=FCMChatWidget');
  const result = chatmod.removeHudmodloader(content);

  assert.equal(result.removed, false);
  assert.equal(result.content, content);
});

// ---------------------------------------------------------------------------
// Preserving the rest of the file
// ---------------------------------------------------------------------------

test('only the hudModList line changes, everything else is byte-identical', () => {
  const content = GENERATED_INI;
  const updated = chatmod.addHudmodloader(content).content;

  assert.equal(updated,
    content.replace('hudModList=', 'hudModList=hudmodloader'));
});

test('a BOM, LF line endings and no trailing newline survive', () => {
  const content = '\uFEFF[General]\nfontSize=14\n[hudModListSettings]\nhudModList=';
  const result = chatmod.addHudmodloader(content);

  assert.equal(result.content,
    '\uFEFF[General]\nfontSize=14\n[hudModListSettings]\nhudModList=hudmodloader');
});

test('a hand-edited key spelling is kept', () => {
  const content = GENERATED_INI.replace('hudModList=', 'hudmodlist=');
  const result = chatmod.addHudmodloader(content);

  assert.ok(result.content.includes('hudmodlist=hudmodloader\r\n'));
});

test('spacing around the key and its value survives an append', () => {
  const content = GENERATED_INI.replace('hudModList=', '  hudModList = FCMChatWidget ');
  const result = chatmod.addHudmodloader(content);

  assert.ok(result.content.includes('  hudModList = FCMChatWidget,hudmodloader \r\n'),
    'the key spelling, the spaces around = and the trailing space are kept');
});

test('a list that separates with ", " is appended in the same style', () => {
  const content = GENERATED_INI.replace('hudModList=',
    'hudModList=FCMChatWidget, OtherWidget');
  const result = chatmod.addHudmodloader(content);

  assert.ok(result.content.includes('hudModList=FCMChatWidget, OtherWidget, hudmodloader\r\n'));
});

test('a hudModList outside the settings section is not the setting', () => {
  // The key only counts inside [hudModListSettings]; a same-named key elsewhere
  // belongs to another feature and must not be edited.
  const content = [
    '[General]',
    'hudModList=',
    '',
    '[hudModListSettings]',
    'hudModList=',
    '',
  ].join('\n');
  const result = chatmod.addHudmodloader(content);

  assert.equal(result.content, [
    '[General]',
    'hudModList=',
    '',
    '[hudModListSettings]',
    'hudModList=hudmodloader',
    '',
  ].join('\n'));
});

test('the section is created when the file has none', () => {
  const content = '[General]\nfontSize=14\n';
  const result = chatmod.addHudmodloader(content);

  assert.equal(result.added, true);
  assert.equal(result.content,
    '[General]\nfontSize=14\n[hudModListSettings]\nhudModList=hudmodloader\n');
});

// ---------------------------------------------------------------------------
// Which mods require the entry
// ---------------------------------------------------------------------------

test('both mods are recognised by their Nexus id', () => {
  const state = bothInstalled();

  assert.equal(chatmod.hudLoaderNeedsTextChat(state, state.persistent.profiles.profile1),
    true);
});

test('the archives are the fallback when a mod has no Nexus id', () => {
  const state = makeState({
    mods: {
      textChat: { attributes: { ba2archives: ['chatmod.ba2'] } },
      hudLoader: { attributes: { ba2archives: ['HUDMODLOADER.BA2'] } },
    },
    modState: { textChat: { enabled: true }, hudLoader: { enabled: true } },
  });

  assert.equal(chatmod.hudLoaderNeedsTextChat(state, state.persistent.profiles.profile1),
    true);
});

test('one mod without the other does not ask for the entry', () => {
  for (const installed of [{ textChat: false }, { hudLoader: false },
    { textChat: false, hudLoader: false }]) {
    const state = bothInstalled(installed);
    assert.equal(
      chatmod.hudLoaderNeedsTextChat(state, state.persistent.profiles.profile1),
      false, `${JSON.stringify(installed)} asked for the entry`);
  }
});

test('a disabled mod does not count', () => {
  const state = bothInstalled();
  state.persistent.profiles.profile1.modState.hudLoader = { enabled: false };

  assert.equal(chatmod.hudLoaderNeedsTextChat(state, state.persistent.profiles.profile1),
    false);
});

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

test('update adds the entry when both mods are enabled', async () => {
  writeIni(GENERATED_INI);
  const api = makeApi(bothInstalled());

  await chatmod.updateChatmodIni(api);

  assert.ok(readIni().includes('hudModList=hudmodloader\r\n'));
});

test('update creates chatmod.ini when the game has not written it yet', async () => {
  // Text Chat writes its config on its first launch, and nothing in Vortex runs
  // while the game is open: a user who installs both mods and starts the game once
  // would otherwise never get the entry.
  const api = makeApi(bothInstalled());
  assert.equal(nodeFs.existsSync(INI_PATH()), false);

  await chatmod.updateChatmodIni(api);

  assert.equal(readIni(), '[hudModListSettings]\nhudModList=hudmodloader');
});

test('update creates Data/configuration/ together with a missing chatmod.ini', async () => {
  nodeFs.rmSync(path.join(gamePath, 'Data', 'configuration'), { recursive: true, force: true });
  const api = makeApi(bothInstalled());

  await chatmod.updateChatmodIni(api);

  assert.ok(readIni().includes('hudModList=hudmodloader'));
});

test('update removes the entry when the HUD Mod Loader is disabled', async () => {
  writeIni(GENERATED_INI.replace('hudModList=', 'hudModList=hudmodloader'));
  const api = makeApi(hudLoaderDisabled());

  // The mod stays installed, so its own record is what says it is off. Its archive
  // can still be in Data/ from the last deployment: the record settles it.
  deployArchive('HUDModLoader.ba2');
  await chatmod.updateChatmodIni(api);

  assert.ok(readIni().includes('hudModList=\r\n'));
});

test('update keeps the entry when HUD Mod Loader is enabled but Text Chat is not', async () => {
  // Only HUD Mod Loader's own state removes the entry: with Text Chat uninstalled
  // its file is dead weight either way, and re-adding on reinstall is a write.
  writeIni(GENERATED_INI.replace('hudModList=', 'hudModList=hudmodloader'));
  const api = makeApi(textChatDisabled());

  await chatmod.updateChatmodIni(api);

  assert.ok(readIni().includes('hudModList=hudmodloader\r\n'));
});

test('removing never creates a missing chatmod.ini', async () => {
  // The removal direction has nothing to remove, and must not write an empty file
  // over one Text Chat has not made yet.
  const api = makeApi(hudLoaderDisabled());

  await chatmod.updateChatmodIni(api);

  assert.equal(nodeFs.existsSync(INI_PATH()), false);
});

test('a loader Vortex does not know keeps its entry while its archive is deployed', async () => {
  // Installed by hand: no Vortex record at all, so the archive in Data/ is the only
  // evidence, and the entry that makes it work must survive.
  writeIni(GENERATED_INI.replace('hudModList=', 'hudModList=hudmodloader'));
  deployArchive('HUDModLoader.ba2');
  const api = makeApi(makeState({
    mods: { textChat: TEXT_CHAT },
    modState: { textChat: { enabled: true } },
  }));

  await chatmod.updateChatmodIni(api);

  assert.ok(readIni().includes('hudModList=hudmodloader\r\n'));
});

test('a loader Vortex does not know loses its entry once the archive is gone', async () => {
  writeIni(GENERATED_INI.replace('hudModList=', 'hudModList=hudmodloader'));
  const api = makeApi(makeState({
    mods: { textChat: TEXT_CHAT },
    modState: { textChat: { enabled: true } },
  }));

  await chatmod.updateChatmodIni(api);

  assert.ok(readIni().includes('hudModList=\r\n'));
});

test('update ignores profiles of other games', async () => {
  writeIni(GENERATED_INI);
  const api = makeApi(bothInstalled());
  api.store.getState = () => {
    const state = bothInstalled();
    state.persistent.profiles.profile1.gameId = 'skyrimse';
    return state;
  };

  await chatmod.updateChatmodIni(api);

  assert.equal(readIni(), GENERATED_INI);
});

test('an unreadable file is reported and does not throw', async () => {
  // A directory where the file belongs: reading it fails with EISDIR, which is
  // not ENOENT, so the user has to hear about it.
  nodeFs.mkdirSync(INI_PATH(), { recursive: true });
  const notifications = [];
  const api = makeApi(bothInstalled(), notifications);

  await chatmod.updateChatmodIni(api);

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'error');
  assert.equal(notifications[0].id, 'fallout76-chatmod-read-error');
});
