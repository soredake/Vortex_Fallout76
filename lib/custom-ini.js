'use strict';

// Everything that touches Fallout76Custom.ini lives here: creating the file when
// it is missing, and keeping sResourceArchive2List in step with the profile.
//
// One module owns the file because it is the one thing the game and the extension
// both write: splitting "create" from "rewrite" put two writers on one file and
// duplicated the error reporting between them.

const { fs, log, util } = require('vortex-api');
const IniParser = require('vortex-parse-ini');

const { CUSTOM_INI_PATH, GAME_ID, INI_DIRECTORY, SETTING_REMOVE_DISABLED } = require('./game');

// WinapiFormat is how Vortex encodes Bethesda INIs. The parser round-trips the
// whole file, so comments, unknown sections and formatting survive an update.
const parser = new IniParser.default(new IniParser.WinapiFormat());

const ARCHIVE_LIST_KEY = 'sResourceArchive2List';

// Minimal Fallout76Custom.ini. bInvalidateOlderFiles=1 is what makes loose files
// and the archives listed in sResourceArchive2List load at all, so a freshly
// created file must include it.
const DEFAULT_CUSTOM_INI = [
  '[Archive]',
  'sResourceArchive2List=',
  'sResourceDataDirsFinal=STRINGS\\',
  'bInvalidateOlderFiles=1',
  '',
].join('\n');

/**
 * Reports an INI problem as an error notification. Without this the only trace of
 * a failure is the Vortex log, which looks identical to "mods are installed but
 * nothing loads". Notification ids are stable so Vortex collapses repeats.
 */
function notifyIniError(api, id, title, err) {
  if (!api || typeof api.sendNotification !== 'function') return;
  const detail = err && err.message
    ? `${err.code ? err.code + ' - ' : ''}${err.message}`
    : 'unknown error';
  api.sendNotification({
    id,
    type: 'error',
    title,
    message: `${detail}. Mods may not load until this is fixed.`,
  });
}

/**
 * Makes sure My Games/Fallout 76 and Fallout76Custom.ini exist.
 *
 * Resolves to true when the INI is usable, false when it could not be created or
 * read; the caller uses that to decide whether refreshing the archive list makes
 * sense. Every failure ends in a user-visible notification.
 */
async function ensureCustomINI(api) {
  try {
    await fs.ensureDirAsync(INI_DIRECTORY);
  } catch (err) {
    log('error', 'Error creating the Fallout 76 documents folder', err);
    notifyIniError(api, 'fallout76-ini-folder-error',
      'Could not create My Games\\Fallout 76', err);
    return false;
  }

  try {
    await fs.statAsync(CUSTOM_INI_PATH);
    return true;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', 'Error reading Fallout76Custom.ini', err);
      notifyIniError(api, 'fallout76-ini-error', 'Error reading Fallout76Custom.ini', err);
      return false;
    }
  }

  try {
    await fs.writeFileAsync(CUSTOM_INI_PATH, DEFAULT_CUSTOM_INI);
    log('info', 'Created Fallout76Custom.ini with default archive settings');
    return true;
  } catch (err) {
    log('error', 'Could not create Fallout76Custom.ini', err);
    notifyIniError(api, 'fallout76-ini-create-error', 'Could not create Fallout76Custom.ini', err);
    return false;
  }
}

/** Splits a comma-separated archive list into trimmed, non-empty names. */
function splitArchiveList(value) {
  return String(value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function uniqueEntries(entries) {
  return [...new Set(entries)];
}

/**
 * Collects the .ba2 names contributed by the mods of one profile.
 *
 * `includeMod(profile, modId)` decides which mods count (enabled ones, or
 * disabled ones for the permissive toggle). A profile can keep a modState entry
 * for a mod that no longer exists in persistent state, and not every mod ships
 * archives, so both cases are skipped instead of crashing.
 */
function getBA2Mods(payload, includeMod) {
  const { profile, state, gameId } = payload;
  const modState = util.getSafe(profile, ['modState'], {});
  const mods = util.getSafe(state, ['persistent', 'mods', gameId], {});

  return Object.keys(modState)
    .filter((modId) => includeMod(profile, modId))
    .map((modId) => util.getSafe(mods, [modId], undefined))
    .filter((mod) => Array.isArray(util.getSafe(mod, ['attributes', 'ba2archives'], undefined)))
    .reduce((archives, mod) => archives.concat(mod.attributes.ba2archives), [])
    .filter(Boolean);
}

/**
 * Decides the exact contents of sResourceArchive2List.
 *
 * Pure on purpose: all file access lives in updateArchiveList, so the rule that
 * decides what the game loads can be tested without Vortex, a game install or an
 * INI parser.
 *
 * - Strict mode (removeDisabled, the default) keeps only archives that enabled
 *   mods provide. That also drops archives from uninstalled mods and manual
 *   entries the user added by hand.
 * - Permissive mode adds archives from enabled mods and keeps every existing
 *   entry except the ones contributed by disabled mods, so manual entries are
 *   preserved.
 *
 * Enabled archives come first, then preserved entries, without duplicates.
 */
function computeArchiveList({ existing, enabled, disabled, removeDisabled }) {
  const enabledArchives = uniqueEntries((enabled || []).filter(Boolean));
  if (removeDisabled) return enabledArchives;

  const disabledArchives = new Set((disabled || []).filter(Boolean));
  const preserved = splitArchiveList(existing).filter((archive) => !disabledArchives.has(archive));
  return uniqueEntries(enabledArchives.concat(preserved));
}

/**
 * Rewrites sResourceArchive2List so the game loads the archives of the current
 * profile.
 *
 * Never throws: a missing game path or an unreadable INI must not break the Vortex
 * event handler that called it.
 */
async function updateArchiveList(profile, api) {
  const state = api.store.getState();
  const removeDisabled = util.getSafe(state,
    ['settings', GAME_ID, SETTING_REMOVE_DISABLED], true);
  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);

  // Without a discovered game there is nothing deployed to describe.
  if (!gamePath) return;

  const payload = { profile, state, gameId: profile.gameId };
  const enabled = getBA2Mods(payload,
    (profile, modId) => util.getSafe(profile, ['modState', modId, 'enabled'], false));
  const disabled = removeDisabled
    ? []
    : getBA2Mods(payload,
      (profile, modId) => !util.getSafe(profile, ['modState', modId, 'enabled'], true));

  let ini;
  try {
    ini = await parser.read(CUSTOM_INI_PATH);
  } catch (err) {
    log('error', 'Error parsing Fallout76Custom.ini', err);
    notifyIniError(api, 'fallout76-ini-read-error', 'Error reading Fallout76Custom.ini', err);
    return;
  }

  // A hand-written or empty INI may have no Archive section at all.
  ini.data = ini.data || {};
  ini.data.Archive = ini.data.Archive || {};

  ini.data.Archive[ARCHIVE_LIST_KEY] = computeArchiveList({
    existing: ini.data.Archive[ARCHIVE_LIST_KEY],
    enabled,
    disabled,
    removeDisabled,
  }).join(',');

  try {
    await parser.write(CUSTOM_INI_PATH, ini);
  } catch (err) {
    log('error', 'Error updating Fallout76Custom.ini', err);
    notifyIniError(api, 'fallout76-ini-write-error', 'Error updating Fallout76Custom.ini', err);
  }
}

/**
 * Returns the profile object that changed between two `persistent.profiles`
 * snapshots, or undefined when nothing changed.
 *
 * Vortex hands over whole state slices; identity comparison is enough because a
 * changed profile is recreated, not mutated.
 */
function getChangedProfile(previous, current) {
  if ((previous === undefined) || (current === undefined)) return undefined;

  const profileIds = Object.keys(previous);
  for (let i = 0; i < profileIds.length; i++) {
    const profileId = profileIds[i];
    if ((previous[profileId] !== current[profileId]) && (current[profileId] !== undefined)) {
      return current[profileId];
    }
  }
  return undefined;
}

module.exports = {
  DEFAULT_CUSTOM_INI,
  ensureCustomINI,
  computeArchiveList,
  getBA2Mods,
  updateArchiveList,
  getChangedProfile,
};
