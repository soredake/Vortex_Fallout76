'use strict';

// Entry point loaded by Vortex. Everything here is wiring: the behavior lives in
// ./lib so it can be required (and tested) outside Vortex's Electron runtime.

const path = require('path');
const { log, selectors, util } = require('vortex-api');

const { GAME_ID, MOD_TYPE_ROOT, STEAM_APP_ID, TOOLS } = require('./lib/game');
const { findGame, findExecutable } = require('./lib/discovery');
const { testForArchives, installAndRegisterArchives } = require('./lib/installer');
const { keepIniFilesBeforeRemoval, forgetUsedIniFiles } = require('./lib/ini-rescue');
const { updateArchiveList, getChangedProfile, ensureCustomINI } = require('./lib/custom-ini');
const { updateHudModLoaderIni, captureHudLinesForRemoval } = require('./lib/hudmodloader');
const { updateChatmodIni } = require('./lib/chatmod');
const { updateUnimapConfig, captureUnimapEntriesForRemoval } = require('./lib/unimap');
const { migrate200, migrateDllMods, migrateHudWidgets, migrateUnimapBooks } =
  require('./lib/migration');
const { Settings, settingsReducer } = require('./lib/settings');

// A deployment touches many mods at once, so profile changes arrive in bursts.
// Writing the INI once per burst keeps the file from being rewritten hundreds of
// times during a single install.
const PROFILE_CHANGE_DEBOUNCE_MS = 500;

// Module scope: only one profile is active, so a single pending timer is enough.
let debounceTimer;
// A burst can arrive while an earlier change is still waiting. Keeping the earliest
// `previous` and the latest `current` gives the refresh the state from before the
// burst, so a change followed by a revert is seen as no change at all.
let pendingProfileChange;

/**
 * Schedules one refresh for a burst of profile changes.
 *
 * The profiles slice changes for every game, so a value is queued without looking at
 * it; `debouncedIniUpdate` filters it out when it belongs to another game.
 */
function queueProfileRefresh(api, previous, current) {
  pendingProfileChange = pendingProfileChange === undefined
    ? { previous, current }
    : { previous: pendingProfileChange.previous, current };

  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    const pending = pendingProfileChange;
    pendingProfileChange = undefined;
    if (pending) debouncedIniUpdate(pending.previous, pending.current, api);
  }, PROFILE_CHANGE_DEBOUNCE_MS);
}

function profileById(api, profileId) {
  const profile = util.getSafe(api.store.getState(),
    ['persistent', 'profiles', profileId], undefined);
  return profile && profile.gameId === GAME_ID ? profile : undefined;
}

/** Returns the active profile for Fallout 76, or undefined for another game. */
function getActiveProfile(api) {
  return profileById(api, selectors.activeProfileId(api.store.getState()));
}

/**
 * Refreshes everything this extension maintains for the game: the archive list in
 * the platform's custom INI, the HUDModLoader widget list in Data/hudmodloader.ini,
 * Text Chat's HUD loader list in Data/configuration/chatmod.ini, and the UniMap map
 * book list in Data/UniMapConfig.xml.
 *
 * The files are independent: a missing or unreadable custom INI does not stop the
 * other lists from being maintained.
 */
function refreshManagedIniFiles(profile, api, { archiveList = true } = {}) {
  return Promise.all([
    archiveList ? updateArchiveList(profile, api) : undefined,
    updateHudModLoaderIni(api),
    updateChatmodIni(api),
    updateUnimapConfig(api),
  ]);
}

/**
 * Runs when Fallout 76 becomes the managed game: makes sure the platform's custom
 * INI exists, then brings sResourceArchive2List and Data/hudmodloader.ini in line
 * with the installed mods.
 */
async function onGameModeActivated(gameId, api) {
  if (gameId !== GAME_ID) return;

  const iniReady = await ensureCustomINI(api);
  const profile = getActiveProfile(api);
  if (profile) await refreshManagedIniFiles(profile, api, { archiveList: iniReady });
}

/**
 * Runs `onGameModeActivated` for a Vortex callback that ignores the returned promise.
 *
 * Vortex's sync event and setup callbacks drop the promise, so an unexpected failure
 * would surface only as an unhandled rejection far from its cause. The refresh itself
 * reports the errors the user can act on; this is the backstop.
 */
function activateGameMode(gameId, api) {
  return onGameModeActivated(gameId, api).catch((err) => {
    log('warn', 'Could not prepare the Fallout 76 config files on game activation', err);
  });
}

function debouncedIniUpdate(previous, current, api) {
  const changedProfile = getChangedProfile(previous, current, GAME_ID);
  if (!changedProfile || !changedProfile.modState) {
    return;
  }
  refreshManagedIniFiles(changedProfile, api)
    .catch((err) => log('warn', 'Could not refresh the Fallout 76 INI files', err));
}

function main(context) {
  context.requireVersion('>=1.2.0');

  // Register the reducer first so the settings exist before the UI reads them.
  context.registerReducer(['settings', GAME_ID], settingsReducer);

  context.registerGame({
    id: GAME_ID,
    name: 'Fallout 76',
    mergeMods: true,
    queryPath: findGame,
    supportedTools: TOOLS,
    queryModPath: () => 'data',
    setup: () => activateGameMode(GAME_ID, context.api),
    logo: path.join('assets', 'gameart.jpg'),
    executable: findExecutable,
    requiredFiles: ['Data'],
    environment: {
      SteamAPPId: STEAM_APP_ID,
    },
    details: {
      steamAppId: STEAM_APP_ID,
    }
  });

  // The installer records each mod's .ba2 files as the `ba2archives` attribute;
  // that attribute is what the archive list is built from. It also records the
  // mod's config files, and needs the API to read the settings and to tell an
  // update from a reinstall, so Vortex's installer callback is wrapped here.
  const installMod = (files, extractPath, gameId, progressDelegate, choices, unattended,
    archivePath, details) => installAndRegisterArchives(files, extractPath, gameId,
    progressDelegate, choices, unattended, archivePath, details, context.api);

  context.registerInstaller('fallout76-installer', 25, testForArchives, installMod);

  // DLL proxies and injectors deploy into the game folder itself, next to
  // Fallout76.exe, instead of Data/. The installer marks a mod that ships a
  // root-level DLL with this type; `test` never matches on its own, so the type is
  // only ever assigned explicitly. It is registered here rather than reusing
  // Vortex's `dinput` type so nothing depends on that extension being enabled.
  context.registerModType(MOD_TYPE_ROOT, 25, (gameId) => gameId === GAME_ID,
    (game) => util.getSafe(context.api.store.getState(),
      ['settings', 'gameMode', 'discovered', game.id, 'path'], undefined),
    () => Promise.resolve(false),
    { name: 'Game Folder (DLL)', mergeMods: true });

  context.registerMigration((oldVersion) => migrate200(context.api, oldVersion));
  // Mods installed before DLL support are Data/ mods, so their dxgi.dll sits where
  // the game never loads it; the repair switches them to the game-folder type.
  context.registerMigration((oldVersion) => migrateDllMods(context.api, oldVersion));
  context.registerMigration((oldVersion) => migrateHudWidgets(context.api, oldVersion));
  // Mods installed before UniMap support are read for their map books once, so
  // their books are listed in Data/UniMapConfig.xml without a reinstall.
  context.registerMigration((oldVersion) => migrateUnimapBooks(context.api, oldVersion));

  // Settings panel, visible only while Fallout 76 is the active game.
  context.registerSettings('Mods', Settings, undefined, () => {
    return selectors.activeGameId(context.api.getState()) === GAME_ID;
  }, 150);

  context.once(() => {
    const activeGameId = selectors.activeGameId(context.api.store.getState());
    if (activeGameId === GAME_ID) {
      activateGameMode(activeGameId, context.api);
    }

    context.api.events.on('gamemode-activated',
      (gameId) => activateGameMode(gameId, context.api));

    context.api.onStateChange(['persistent', 'profiles'], (previous, current) => {
      queueProfileRefresh(context.api, previous, current);
    });

    // Switching to a profile that is already deployed changes neither the profile
    // object identity nor the deployment, so neither the handler above nor
    // did-deploy fires; rewrite for the newly active profile here. The write is
    // idempotent.
    //
    // Vortex emits this with the new active profile id alone, after the state has
    // moved: `events.emit('profile-did-change', current)`. That id is undefined when
    // the user deleted the last profile or cancelled a switch, and the event also
    // fires for other games' profiles, so both cases are filtered out here. The
    // promise is only returned for tests; the emitter ignores it.
    context.api.events.on('profile-did-change', (profileId) => {
      if (!profileId) return undefined;

      const profile = profileById(context.api, profileId);
      if (!profile) return undefined;
      return refreshManagedIniFiles(profile, context.api).catch((err) => {
        log('warn', 'Could not refresh the Fallout 76 INI files after a profile switch', err);
      });
    });

    // Deployments ("Apply" or automatic) don't change the profile, so the
    // onStateChange handler above never fires for them. Vortex emits "did-deploy"
    // once deployment has finished, which is the cue to refresh the archive list.
    context.api.onAsync('did-deploy', async (profileId) => {
      const profile = profileById(context.api, profileId);
      if (profile) await refreshManagedIniFiles(profile, context.api);
    });

    // Replacing a mod undeploys the old version before the new archive is
    // installed, which would delete the config files the user edited. Vortex emits
    // this before that undeployment, so the files are still readable here. It is
    // awaited, so the copies are on disk before the installer runs.
    //
    // The same event is where HUD widget names are remembered: the mod records
    // still exist now, and an uninstall is final, so its line in
    // Data/hudmodloader.ini has to be pruned from here (a replacement keeps the
    // mod, and its names are not pruned).
    //
    // UniMap map book entries are also remembered here for the same reason.
    context.api.onAsync('will-remove-mods', async (gameId, modIds, options) => {
      captureHudLinesForRemoval(context.api, gameId, modIds, options);
      captureUnimapEntriesForRemoval(context.api, gameId, modIds, options);
      await keepIniFilesBeforeRemoval(context.api, gameId, modIds, options);
    });

    // The copies that install used are dropped only once Vortex reports success: a
    // failed install leaves the old mod removed, so they are all that is left.
    //
    // `did-install-mod` is emitted with `events.emit`, not `emitAndAwait`, so this has
    // to be a plain listener. An `onAsync` handler for a plain event makes Vortex show
    // an "Invalid event handler" error every time it fires (including after every
    // successful install), because the arguments do not end in the marker
    // `emitAndAwait` appends. Nothing waits for the result anyway.
    context.api.events.on('did-install-mod', (gameId, archiveId) => {
      if (gameId !== GAME_ID) return;
      forgetUsedIniFiles(archiveId).catch((err) => {
        log('warn', 'Could not drop the kept .ini copies of a finished install', err);
      });
    });
  });

  return true;
}

module.exports = { default: main };
