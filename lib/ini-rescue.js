'use strict';

// Mods often ship .ini files the user is expected to edit (a config in Data/, a
// settings file next to a .ba2). Vortex replaces an updated mod the way it removes
// one: the old deployment is undone before the new archive is installed, so the
// deployed file the user edited is deleted and nothing is left to preserve.
//
// This module copies those files out of the game folder before that happens, and
// hands them back to the installer. The copies live in
// My Games/Fallout 76/ini-rescue, mirroring the destination paths a mod deploys
// to, so a single folder holds the user's version of every replaced .ini without
// needing the mod id or profile the old install came from.

const path = require('path');
const { fs, log, util } = require('vortex-api');

const { GAME_ID, iniRescueDirectory } = require('./game');

const INI_EXT = '.ini';

// Copies an install has used, waiting for that install to report success. The old
// mod is already removed by then, so a copy is the only one of the user's edits
// left until the new version is deployed; dropping it before Vortex confirms the
// install would lose them if the install fails.
const pendingForget = new Set();

function isIniFile(file) {
  return path.extname(String(file || '')).toLowerCase() === INI_EXT;
}

/** Where a mod file with this destination ends up once it is deployed. */
function deployedPath(gamePath, destination) {
  return path.join(gamePath, 'Data', destination);
}

/** Where the user's copy of a replaced mod's .ini file is kept. */
function rescuePath(destination) {
  return path.join(iniRescueDirectory(), destination);
}

/** Reads a file, treating "not there" as a normal answer instead of a failure. */
async function readIfPresent(file) {
  try {
    return await fs.readFileAsync(file);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('warn', 'Could not read a .ini file', { file, error: err.message });
    }
    return undefined;
  }
}

/**
 * Returns the user's own copy of an .ini file, or undefined when there is none.
 *
 * The deployed file is read first: it is still in place when the old mod is not
 * replaced (installing the same archive as a variant keeps it deployed).
 * Otherwise the copy taken before the old mod was removed is used.
 */
async function readIniToKeep(destination, gamePath) {
  const deployed = await readIfPresent(deployedPath(gamePath, destination));
  if (deployed !== undefined) return deployed;
  return readIfPresent(rescuePath(destination));
}

/** Drops the copy kept for this destination. */
async function forgetIniToKeep(destination) {
  try {
    await fs.removeAsync(rescuePath(destination));
  } catch (err) {
    log('warn', 'Could not remove a kept .ini file', { destination, error: err.message });
  }
}

/** Notes that an install used the copy kept for this destination. */
function rememberIniForget(destination) {
  pendingForget.add(destination);
}

/**
 * Drops the copies the install that just finished used.
 *
 * Called from `did-install-mod`, which Vortex only emits once the install
 * succeeded. A failed install leaves the copy where it is, along with the user's
 * edits it holds.
 */
async function forgetInstalledIniFiles() {
  const destinations = [...pendingForget];
  pendingForget.clear();

  for (const destination of destinations) {
    await forgetIniToKeep(destination);
  }
}

/**
 * Copies the .ini files of the mods about to be replaced out of the game folder.
 *
 * Runs on `will-remove-mods`, which Vortex emits before it undeploys the mods, so
 * the files the user edited are still there. The list of files comes from the
 * `iniFiles` attribute the installer records; a mod installed by an older version
 * of this extension has none, and simply has nothing preserved on its first
 * update.
 *
 * Never throws: a failure here must not abort the removal the user asked for.
 */
async function keepIniFilesBeforeRemoval(api, gameId, modIds, options) {
  try {
    if (gameId !== GAME_ID) return;
    // An uninstall is final, so its .ini files are the user's own business; only a
    // replacement is followed by an install that could overwrite them.
    if (!options || options.willBeReplaced !== true) return;
    if (!Array.isArray(modIds) || modIds.length === 0) return;

    const state = api.store.getState();
    const gamePath = util.getSafe(state,
      ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
    if (gamePath === undefined) return;

    const mods = util.getSafe(state, ['persistent', 'mods', gameId], {});

    for (const modId of modIds) {
      const destinations = util.getSafe(mods, [modId, 'attributes', 'iniFiles'], []);
      if (!Array.isArray(destinations)) continue;

      for (const destination of destinations) {
        if (!isIniFile(destination)) continue;

        const content = await readIfPresent(deployedPath(gamePath, destination));
        if (content === undefined) continue;

        try {
          await fs.ensureDirAsync(path.dirname(rescuePath(destination)));
          await fs.writeFileAsync(rescuePath(destination), content);
          log('info', 'Kept a mod .ini file across a replacement', destination);
        } catch (err) {
          log('warn', 'Could not keep a mod .ini file across a replacement',
            { destination, error: err.message });
        }
      }
    }
  } catch (err) {
    log('warn', 'Could not keep the .ini files of a replaced mod', err.message);
  }
}

module.exports = {
  isIniFile,
  deployedPath,
  rescuePath,
  readIniToKeep,
  forgetIniToKeep,
  rememberIniForget,
  forgetInstalledIniFiles,
  keepIniFilesBeforeRemoval,
};
