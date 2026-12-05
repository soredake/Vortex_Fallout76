'use strict';

// Mods often ship .ini files, and UniMapConfig.xml, that the user is expected to
// edit. Vortex replaces an updated mod the way it removes one: the old deployment is
// undone before the new archive is installed, so the deployed file the user edited is
// deleted and nothing is left to preserve.
//
// This module copies those files out of the game folder before that happens, and
// hands them back to the installer. The copies live in
// My Games/Fallout 76/ini-rescue, mirroring the paths a mod deploys to, so one
// folder holds the user's version of every replaced config file.

const path = require('path');
const { fs, log, selectors, util } = require('vortex-api');

const { GAME_ID, MOD_TYPE_ROOT, iniRescueDirectory } = require('./game');

const INI_EXT = '.ini';
// The one XML file with user edits worth keeping. Other XML files are mod data.
const UNIMAP_CONFIG = 'unimapconfig.xml';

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

/** Whether a destination is UniMapConfig.xml, in any folder and any casing. */
function isUniMapConfigFile(file) {
  const name = path.basename(String(file || '').replace(/\\/g, '/'));
  return name.toLowerCase() === UNIMAP_CONFIG;
}

/** The files preserved across an update: .ini files and only UniMapConfig.xml. */
function isKeptFile(file) {
  return isIniFile(file) || isUniMapConfigFile(file);
}

/**
 * Whether a mod type deploys into the game folder instead of `Data/`.
 *
 * Only DLL mods (XSCAL and friends) are deployed there; every other mod is a `Data/`
 * mod, including the ones installed before the type existed, which record nothing.
 */
function isRootModType(modType) {
  return modType === MOD_TYPE_ROOT;
}

/**
 * Where a mod file with this destination ends up once it is deployed.
 *
 * The destination is relative to that mod's deployment root, which is the game
 * folder for a DLL mod and `Data/` for everything else.
 */
function deployedPath(gamePath, destination, isRoot) {
  return path.join(isRoot ? gamePath : path.join(gamePath, 'Data'), destination);
}

/**
 * Where the user's copy of a replaced mod's config file is kept.
 *
 * Root mods are filed under `root/`: their destinations are relative to the game
 * folder, so without the prefix a `Data/` mod shipping `xscal.ini` and a root mod
 * shipping `xscal.ini` would share one copy.
 */
function rescuePath(destination, isRoot = false) {
  return path.join(iniRescueDirectory(), isRoot ? path.join('root', destination) : destination);
}

/** Reads a file, treating "not there" as a normal answer instead of a failure. */
async function readIfPresent(file) {
  try {
    return await fs.readFileAsync(file);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('warn', 'Could not read a kept config file', { file, error: err.message });
    }
    return undefined;
  }
}

/**
 * Returns the user's own copy of a kept config file, or undefined when there is none.
 *
 * The deployed file is read first: it is still in place when the old mod is not
 * replaced (installing the same archive as a variant keeps it deployed). Otherwise
 * the copy taken before the old mod was removed is used. `isRoot` says where this
 * mod deploys, because a DLL mod's files are not under `Data/`.
 */
async function readIniToKeep(destination, gamePath, isRoot) {
  const deployed = await readIfPresent(deployedPath(gamePath, destination, isRoot));
  if (deployed !== undefined) return deployed;
  return readIfPresent(rescuePath(destination, isRoot));
}

/** Removes one kept copy. */
async function removeCopy(file) {
  try {
    await fs.removeAsync(file);
  } catch (err) {
    log('warn', 'Could not remove a kept config file', { file, error: err.message });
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
function rememberUsedIniFiles(archiveId, destinations, isRoot) {
  usedCopies = {
    archiveId,
    files: destinations.map((destination) => rescuePath(destination, isRoot)),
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
 * Lists the kept files inside a folder, as destinations relative to Data/.
 *
 * This is how the files to preserve are found: the folder is the mod's staging
 * folder, which mirrors Data/ exactly and is what Vortex deletes right after the
 * removal, so no per-mod record of shipped config files has to be kept anywhere.
 */
async function keptFilesIn(root, prefix = '') {
  let entries;

  try {
    entries = await fs.readdirAsync(root, { withFileTypes: true });
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('warn', 'Could not read a mod folder while keeping its config files',
        { root, error: err.message });
    }
    return [];
  }

  const found = [];
  for (const entry of entries) {
    const destination = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      found.push(...await keptFilesIn(path.join(root, entry.name), destination));
    } else if (isKeptFile(destination)) {
      found.push(destination);
    }
  }

  return found;
}

/**
 * Copies the kept files of the mods about to be replaced out of the game folder.
 *
 * Runs on `will-remove-mods`, which Vortex emits before it undeploys the mods, so
 * the files the user edited are still there. Never throws: a failure here must not
 * abort the removal the user asked for.
 */
async function keepIniFilesBeforeRemoval(api, gameId, modIds, options) {
  try {
    if (gameId !== GAME_ID) return;
    // An uninstall is final, so its config files are the user's own business; only a
    // replacement is followed by an install that could overwrite them.
    if (!options || options.willBeReplaced !== true) return;
    if (!Array.isArray(modIds) || modIds.length === 0) return;

    const state = api.store.getState();
    const gamePath = util.getSafe(state,
      ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
    if (gamePath === undefined) return;

    const stagingRoot = selectors.installPathForGame(state, gameId);
    if (typeof stagingRoot !== 'string' || stagingRoot.length === 0) {
      log('warn', 'Cannot keep the config files of a replaced mod: its staging folder is unknown');
      return;
    }

    const mods = util.getSafe(state, ['persistent', 'mods', gameId], {});

    for (const modId of modIds) {
      const installationPath = util.getSafe(mods, [modId, 'installationPath'], undefined);
      if (typeof installationPath !== 'string' || installationPath.length === 0) continue;

      // Where the mod deploys decides where its config files are: a DLL mod puts them
      // beside the executable, so reading `Data/` there would find nothing and the
      // update would overwrite the user's file.
      const isRoot = isRootModType(util.getSafe(mods, [modId, 'type'], undefined));

      const destinations = await keptFilesIn(path.join(stagingRoot, installationPath));

      for (const destination of destinations) {
        const content = await readIfPresent(deployedPath(gamePath, destination, isRoot));
        // Not deployed (disabled mod, or the file was never part of the deployment):
        // there is no version of it the user could have edited.
        if (content === undefined) continue;

        try {
          await fs.ensureDirAsync(path.dirname(rescuePath(destination, isRoot)));
          await fs.writeFileAsync(rescuePath(destination, isRoot), content);
        } catch (err) {
          log('warn', 'Could not keep a mod config file across a replacement',
            { destination, error: err.message });
        }
      }
    }
  } catch (err) {
    log('warn', 'Could not keep the config files of a replaced mod', err.message);
  }
}

module.exports = {
  isIniFile,
  isUniMapConfigFile,
  isKeptFile,
  isRootModType,
  rescuePath,
  readIniToKeep,
  rememberUsedIniFiles,
  forgetUsedIniFiles,
  keepIniFilesBeforeRemoval,
};
