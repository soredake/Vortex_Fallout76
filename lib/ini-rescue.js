'use strict';

// Mods often ship .ini files the user is expected to edit. Vortex replaces an
// updated mod the way it removes one: the old deployment is undone before the new
// archive is installed, so the deployed file the user edited is deleted and
// nothing is left to preserve.
//
// This module copies those files out of the game folder before that happens, and
// hands them back to the installer. The copies live in
// My Games/Fallout 76/ini-rescue, mirroring the paths a mod deploys to, so one
// folder holds the user's version of every replaced .ini.

const path = require('path');
const { fs, log, selectors, util } = require('vortex-api');

const { GAME_ID, iniRescueDirectory } = require('./game');

const INI_EXT = '.ini';

// The copies the last started install used, waiting for that install to report
// success: the old mod is already removed by then, so they are the only thing
// holding the user's edits until the new version is deployed.
//
// Recorded as absolute paths, so an entry left over from an install that never
// finished cannot delete a copy that a later install happens to keep at the same
// destination, and tagged with the archive the install came from, so a different
// install finishing first does not drop them either.
let usedCopies;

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
 * replaced (installing the same archive as a variant keeps it deployed). Otherwise
 * the copy taken before the old mod was removed is used.
 */
async function readIniToKeep(destination, gamePath) {
  const deployed = await readIfPresent(deployedPath(gamePath, destination));
  if (deployed !== undefined) return deployed;
  return readIfPresent(rescuePath(destination));
}

/** Removes one kept copy. */
async function removeCopy(file) {
  try {
    await fs.removeAsync(file);
  } catch (err) {
    log('warn', 'Could not remove a kept .ini file', { file, error: err.message });
  }
}

/**
 * Records the copies an install has taken over.
 *
 * They are dropped on `did-install-mod`, which Vortex emits only once the install
 * succeeded: when it fails, the old mod is already removed and the copy is the last
 * place the user's edits exist. A destination whose copy could not be written into
 * the install is not recorded, so that copy survives as well.
 */
function rememberUsedIniFiles(archiveId, destinations) {
  usedCopies = {
    archiveId,
    files: destinations.map((destination) => rescuePath(destination)),
  };
}

/**
 * Drops the copies of the install that reported success, and only those: the id is
 * the archive this install came from, so an install still in progress keeps its
 * copies.
 */
async function forgetUsedIniFiles(archiveId) {
  if (usedCopies === undefined) return;
  if (usedCopies.archiveId !== archiveId) return;

  const { files } = usedCopies;
  usedCopies = undefined;

  for (const file of files) {
    await removeCopy(file);
  }
}

/**
 * Lists the .ini files inside a folder, as destinations relative to Data/.
 *
 * This is how the files to preserve are found: the folder is the mod's staging
 * folder, which mirrors Data/ exactly and is what Vortex deletes right after the
 * removal, so no per-mod record of shipped .ini files has to be kept anywhere.
 */
async function iniFilesIn(root, prefix = '') {
  let entries;

  try {
    entries = await fs.readdirAsync(root, { withFileTypes: true });
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('warn', 'Could not read a mod folder while keeping its .ini files',
        { root, error: err.message });
    }
    return [];
  }

  const found = [];
  for (const entry of entries) {
    const destination = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      found.push(...await iniFilesIn(path.join(root, entry.name), destination));
    } else if (isIniFile(destination)) {
      found.push(destination);
    }
  }

  return found;
}

/**
 * Copies the .ini files of the mods about to be replaced out of the game folder.
 *
 * Runs on `will-remove-mods`, which Vortex emits before it undeploys the mods, so
 * the files the user edited are still there. Never throws: a failure here must not
 * abort the removal the user asked for.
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

    const stagingRoot = selectors.installPathForGame(state, gameId);
    if (typeof stagingRoot !== 'string' || stagingRoot.length === 0) {
      log('warn', 'Cannot keep the .ini files of a replaced mod: its staging folder is unknown');
      return;
    }

    const mods = util.getSafe(state, ['persistent', 'mods', gameId], {});

    for (const modId of modIds) {
      const installationPath = util.getSafe(mods, [modId, 'installationPath'], undefined);
      if (typeof installationPath !== 'string' || installationPath.length === 0) continue;

      const destinations = await iniFilesIn(path.join(stagingRoot, installationPath));

      for (const destination of destinations) {
        const content = await readIfPresent(deployedPath(gamePath, destination));
        // Not deployed (disabled mod, or the file was never part of the deployment):
        // there is no version of it the user could have edited.
        if (content === undefined) continue;

        try {
          await fs.ensureDirAsync(path.dirname(rescuePath(destination)));
          await fs.writeFileAsync(rescuePath(destination), content);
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
  rescuePath,
  readIniToKeep,
  rememberUsedIniFiles,
  forgetUsedIniFiles,
  keepIniFilesBeforeRemoval,
};
