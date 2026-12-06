'use strict';

const path = require('path');
const { fs, log, util } = require('vortex-api');
const winapi = require('winapi-bindings');

const {
  STEAM_APP_ID,
  XBOX_ID,
  STEAM_CUSTOM_INI,
  XBOX_CUSTOM_INI,
} = require('./game');

const STEAM_EXE = 'Fallout76.exe';
const XBOX_EXE = 'Project76_GamePass.exe';

// Uninstall key written by the Bethesda.net launcher. The launcher is retired, so
// this only helps users who still have that install; it must never throw.
const BETHESDA_UNINSTALL_KEY
  = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Fallout 76';

/**
 * Xbox / Game Pass installs keep the game files in a `Content` folder while Steam
 * installs do not, and Vortex needs the folder that actually holds Data/ (mods are
 * deployed to `<game path>/Data`). Rather than trusting a store id, pick whichever
 * candidate contains Data and fall back to what the store reported.
 */
function resolveGameRoot(candidatePath) {
  if (!candidatePath) return candidatePath;

  for (const candidate of [candidatePath, path.join(candidatePath, 'Content')]) {
    try {
      if (fs.statSync(path.join(candidate, 'Data')).isDirectory()) return candidate;
    } catch (err) {
      // Not this one; try the next candidate.
    }
  }

  return candidatePath;
}

/**
 * Locates the game through Vortex's store helpers, falling back to the
 * Bethesda.net registry entry.
 *
 * The fallback used to read an undeclared `instPath`, so a user without a
 * Steam/Xbox install got a ReferenceError instead of a usable message.
 */
async function findGame() {
  let game;
  try {
    game = await util.GameStoreHelper.findByAppId([STEAM_APP_ID, XBOX_ID]);
  } catch (discoveryError) {
    return resolveGameRoot(findBethesdaNetInstallPath(discoveryError));
  }

  // Found, but without a folder: not a discovery failure, so the store's message
  // would not explain it. Say what the user can do instead of resolving to ''.
  const gamePath = game && game.gamePath;
  if (!gamePath) {
    throw new Error('Steam or Xbox lists Fallout 76 as installed but reported no game '
      + 'folder. Set the game path by hand in Vortex\'s Games tab.');
  }

  return resolveGameRoot(gamePath);
}

function findBethesdaNetInstallPath(discoveryError) {
  let registryValue;
  try {
    registryValue = winapi.RegGetValue('HKEY_LOCAL_MACHINE', BETHESDA_UNINSTALL_KEY, 'Path');
  } catch (err) {
    registryValue = undefined;
  }

  // winapi-bindings has returned both the bare value and a { value } wrapper
  // depending on version, so accept either shape.
  const installPath = registryValue && typeof registryValue === 'object' && 'value' in registryValue
    ? registryValue.value
    : registryValue;

  if (!installPath || typeof installPath !== 'string') {
    const reason = discoveryError && discoveryError.message ? `: ${discoveryError.message}` : '';
    throw new Error(`Fallout 76 was not found through Steam, Xbox or the Bethesda.net registry key${reason}`);
  }

  log('info', 'Fallout 76 located through the Bethesda.net registry key', installPath);
  return installPath;
}

/**
 * Picks the executable Vortex should launch.
 *
 * Steam installs ship Fallout76.exe, Xbox/Game Pass installs
 * Project76_GamePass.exe. When neither exists the Steam name is returned anyway
 * and the failure is logged, which keeps game registration usable for a broken
 * or portable install.
 */
function findExecutable(discoveryPath) {
  if (!discoveryPath) return STEAM_EXE;

  try {
    fs.statSync(path.join(discoveryPath, STEAM_EXE));
    return STEAM_EXE;
  } catch (err) {
    // Not a Steam install; try the Xbox executable below.
  }

  try {
    fs.statSync(path.join(discoveryPath, XBOX_EXE));
    return XBOX_EXE;
  } catch (err) {
    // Neither executable exists.
  }

  log('error', 'Neither the Steam nor the Xbox EXE exists for Fallout 76');
  return STEAM_EXE;
}

/**
 * Selects the game's custom INI name from the executable in its discovered folder.
 * Unknown or incomplete installs keep the Steam default, matching findExecutable.
 */
function customIniFilename(discoveryPath) {
  return findExecutable(discoveryPath).toLowerCase() === XBOX_EXE.toLowerCase()
    ? XBOX_CUSTOM_INI
    : STEAM_CUSTOM_INI;
}

module.exports = { findGame, findExecutable, customIniFilename };
