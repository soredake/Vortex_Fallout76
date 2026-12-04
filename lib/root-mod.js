'use strict';

// Some Fallout 76 mods are DLL proxies or injectors: `dxgi.dll` has to sit next to
// the game executable, not in `Data/`, usually with a config like `xscal.ini` beside
// it. A mod type whose `getPath` is the game folder deploys there, which is how
// Vortex's own `dinput` type works, so a mod that ships a root-level DLL is switched
// to the type this extension registers for it (see lib/installer.js, lib/game.js).
//
// Two of those cannot be deployed at the same time: the game loads one `dxgi.dll`
// from its own folder, so the second mod would replace the first one's file and the
// first mod would silently stop doing anything. That is refused at install time
// rather than resolved by overwriting.

const path = require('node:path');
const { fs, util } = require('vortex-api');

const DLL_EXT = '.dll';

/**
 * Whether a destination is a DLL directly in the game folder (`dxgi.dll`) rather
 * than somewhere under `Data/` (`Data/F4SE/Plugins/x.dll`).
 */
function isRootDll(destination) {
  const name = String(destination || '');
  if (name.includes('/') || name.includes('\\')) return false;
  return path.extname(name).toLowerCase() === DLL_EXT;
}

/** The root-level DLLs of a mod's install instructions. */
function rootDllsOf(copies) {
  return copies
    .filter((copy) => isRootDll(copy.destination))
    .map((copy) => copy.destination);
}

/** Whether a mod has to be deployed to the game root instead of `Data/`. */
function isRootMod(copies) {
  return copies.some((copy) => isRootDll(copy.destination));
}

function modName(mod, modId) {
  const attributes = (mod && mod.attributes) || {};
  return attributes.name || attributes.modName || modId;
}

/**
 * Names of the mods that record having installed each DLL, lowercased by file name.
 *
 * Only a hint for the message: the file on disk is the real evidence (it may have
 * been put there by hand, or by a mod installed before this was recorded), so a
 * conflict is reported even when no mod claims the name.
 */
function dllOwners(state, gameId, replacedInstallationPath) {
  const owners = new Map();
  const mods = util.getSafe(state, ['persistent', 'mods', gameId], {});

  for (const [modId, mod] of Object.entries(mods)) {
    // The version being replaced is removed before the install, so its files are not
    // what stands in the way.
    if (replacedInstallationPath !== undefined
      && mod.installationPath === replacedInstallationPath) {
      continue;
    }

    const shipped = util.getSafe(mod, ['attributes', 'rootDlls'], []);
    if (!Array.isArray(shipped)) continue;

    for (const dll of shipped) {
      const key = String(dll).toLowerCase();
      if (!owners.has(key)) owners.set(key, modName(mod, modId));
    }
  }

  return owners;
}

async function isPresent(file) {
  return fs.statAsync(file).then(() => true, () => false);
}

/**
 * Root-level DLLs this install would overwrite, with the mod that installed each of
 * them when one is known.
 *
 * Resolves to `[{ dll, name }]`, empty when nothing is in the way. The check is of
 * the files themselves: a mod that ships `dxgi.dll` always conflicts with an
 * existing `dxgi.dll`, whoever put it there.
 */
async function findDllConflicts(gamePath, dlls, owners) {
  const conflicts = [];
  if (gamePath === undefined) return conflicts;

  for (const dll of dlls) {
    if (!await isPresent(path.join(gamePath, dll))) continue;
    conflicts.push({ dll, name: owners.get(dll.toLowerCase()) });
  }

  return conflicts;
}

/**
 * The message shown when an install is refused.
 *
 * It names the file and the mod, and says what to do about it: disabling the mod is
 * not enough on its own, Vortex has to deploy afterwards so the file leaves the game
 * folder.
 */
function conflictMessage(conflicts) {
  const found = conflicts.map(({ dll, name }) => (name === undefined
    ? `${dll} is already in the game folder.`
    : `${dll} is already installed by "${name}".`));

  return `${found.join(' ')} Two mods cannot provide the same DLL. Disable the other `
    + 'mod and deploy so its file is removed, then install this mod again.';
}

module.exports = {
  isRootDll,
  rootDllsOf,
  isRootMod,
  dllOwners,
  findDllConflicts,
  conflictMessage,
};
