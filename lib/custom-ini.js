'use strict';

const path = require('path');

// Everything that touches the game's custom INI lives here: creating the file when
// missing, and keeping sResourceArchive2List in step with the profile.
//
// One module owns the file because it is the one thing the game and the extension
// both write: splitting "create" from "rewrite" put two writers on one file and
// duplicated the error reporting between them.

const { fs, log, util } = require('vortex-api');
const IniParser = require('vortex-parse-ini');

const {
  customIniPath,
  iniDirectory,
  GAME_ID,
  SETTING_REMOVE_DISABLED,
  SETTING_SHORTEN_ARCHIVES,
} = require('./game');
const { customIniFilename } = require('./discovery');
const { applyArchiveOrder, ensureModOrderFile, readModOrder } = require('./mod-order');

// WinapiFormat is how Vortex encodes Bethesda INIs. The parser round-trips the
// whole file, so comments, unknown sections and formatting survive an update.
const parser = new IniParser.default(new IniParser.WinapiFormat());

const ARCHIVE_LIST_KEY = 'sResourceArchive2List';
const INI_BACKUP_SUFFIX = '.bak';
const INI_TEMP_SUFFIX = '.tmp';

// Minimal custom INI. bInvalidateOlderFiles=1 is what makes loose files
// and the archives listed in sResourceArchive2List load at all, so a freshly
// created file must include it. The content is pure ASCII, which is byte-identical
// in ANSI/CP-1252 and UTF-8, so the encoding writeFileAsync picks cannot make the
// file unreadable to the game.
const DEFAULT_CUSTOM_INI = [
  '[Archive]',
  'sResourceArchive2List=',
  'sResourceDataDirsFinal=STRINGS\\',
  'bInvalidateOlderFiles=1',
  '',
].join('\n');

// Deployments, profile changes and game activation can each trigger a rewrite, and
// every rewrite is read-modify-write. Two overlapping calls would let the later one
// write a list built from a stale read (disable a mod and quickly re-enable it and
// its archives can vanish), so all INI work is queued through this chain.
let iniQueue = Promise.resolve();

function withIniQueue(task) {
  const run = iniQueue.then(task, task);
  // The queue must survive a rejected task, or one failure would stall every
  // later write.
  iniQueue = run.then(() => undefined, () => undefined);
  return run;
}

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
 * Makes sure My Games/Fallout 76 and the platform's custom INI exist.
 *
 * Resolves to true when the INI is usable, false when it could not be created or
 * read; the caller uses that to decide whether refreshing the archive list makes
 * sense. Every failure ends in a user-visible notification.
 */
function ensureCustomINI(api) {
  return withIniQueue(() => createCustomINI(api));
}

function customIniPathForApi(api) {
  const state = api.store.getState();
  const discoveryPath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  return customIniPath(customIniFilename(discoveryPath));
}

async function createCustomINI(api) {
  const directory = iniDirectory();
  const iniPath = customIniPathForApi(api);
  const iniName = path.basename(iniPath);

  try {
    await fs.ensureDirAsync(directory);
  } catch (err) {
    log('error', 'Error creating the Fallout 76 documents folder', err);
    notifyIniError(api, 'fallout76-ini-folder-error',
      'Could not create My Games\\Fallout 76', err);
    return false;
  }

  // mod-order.txt lives in the same folder and decides the archive order, so it has
  // to exist before the first rewrite rather than after a deploy happens to run.
  await ensureModOrderFile();

  try {
    await fs.statAsync(iniPath);
    return true;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', `Error reading ${iniName}`, err);
      notifyIniError(api, 'fallout76-ini-error', `Error reading ${iniName}`, err);
      return false;
    }
  }

  try {
    await fs.writeFileAsync(iniPath, DEFAULT_CUSTOM_INI);
    log('info', `Created ${iniName} with default archive settings`);
    return true;
  } catch (err) {
    log('error', `Could not create ${iniName}`, err);
    notifyIniError(api, 'fallout76-ini-create-error', `Could not create ${iniName}`, err);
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

/**
 * Drops duplicates, comparing archive names the way Windows does: `ChatMod.ba2`
 * and `chatmod.ba2` are one file, and two list entries for it would ask the game to
 * load it twice. The spelling that came first is what gets written.
 */
function uniqueEntries(entries) {
  const seen = new Set();
  const unique = [];
  for (const entry of entries) {
    const key = String(entry).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

// Archive order decides which mod wins when two ship the same file. Sorting makes
// that order the same in every session instead of following object key order,
// which shifts as mods are enabled and disabled. Archives the user lists in
// mod-order.txt are moved to the end afterwards, where they can override the rest.
function compareArchiveNames(a, b) {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Finds the archive-list key regardless of case. A hand-edited INI can spell it
 * `sResourceArchive2list`; writing our canonical spelling next to it would leave
 * two keys in the section and let the game read the stale one.
 */
function findArchiveListKey(archiveSection) {
  const wanted = ARCHIVE_LIST_KEY.toLowerCase();
  const existing = Object.keys(archiveSection)
    .find((key) => key.toLowerCase() === wanted);
  return existing || ARCHIVE_LIST_KEY;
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
 * Enabled archives come first in a stable (name) order, then preserved entries in
 * the order the file already had them, without duplicates. Finally the archives
 * listed in mod-order.txt are moved to the end, in the order that file lists them,
 * because the game only lets the last archive win a conflict.
 */
function computeArchiveList({ existing, enabled, disabled, removeDisabled, priority }) {
  const enabledArchives = uniqueEntries((enabled || []).filter(Boolean)).sort(compareArchiveNames);

  let archives = enabledArchives;
  if (!removeDisabled) {
    // Archive names are file names, so the comparison has to ignore case: a mod
    // enabled through one spelling must not keep an archive a disabled mod lists
    // with another.
    const disabledArchives = new Set((disabled || []).filter(Boolean)
      .map((archive) => String(archive).toLowerCase()));
    const preserved = splitArchiveList(existing)
      .filter((archive) => !disabledArchives.has(archive.toLowerCase()));
    archives = uniqueEntries(enabledArchives.concat(preserved));
  }

  return applyArchiveOrder(archives, priority);
}

/**
 * Copies the INI once, before the extension first rewrites it.
 *
 * The file commonly holds the user's own graphics/language/control tweaks, so a
 * parser surprise should cost them a restore, not their settings. Only the first
 * version is kept; later runs leave an existing backup alone.
 */
async function backupIniOnce(iniPath) {
  const backupPath = iniPath + INI_BACKUP_SUFFIX;

  try {
    await fs.statAsync(backupPath);
    return;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  await fs.copyAsync(iniPath, backupPath);
  log('info', 'Created a backup of the Fallout 76 custom INI', backupPath);
}

/**
 * Writes through a temporary file and renames it into place, so a crash or a full
 * disk leaves either the old INI or the new one, never a half-written file.
 *
 * The temp file starts as a byte copy of the original on purpose. Vortex's Windows
 * INI format does not serialize the whole document: it applies only the keys that
 * changed, through WritePrivateProfileString, which edits the file at the given
 * path. Handing it a path that does not exist yet would (a) produce a file holding
 * nothing but the archive list, losing every other section and comment on rename,
 * and (b) get whatever encoding Windows picks for a new file, dropping the BOM and
 * re-encoding non-ASCII bytes. Editing a copy keeps both: the bytes the rewrite does
 * not touch are already there, and an existing file keeps its own encoding.
 */
async function writeIniAtomically(iniPath, ini) {
  const tempPath = iniPath + INI_TEMP_SUFFIX;

  try {
    await fs.copyAsync(iniPath, tempPath);
    await parser.write(tempPath, ini);
    await fs.renameAsync(tempPath, iniPath);
  } catch (err) {
    try {
      await fs.removeAsync(tempPath);
    } catch (cleanupError) {
      // A leftover .tmp is harmless; the failure above is what matters.
    }
    throw err;
  }
}

/**
 * Rewrites sResourceArchive2List so the game loads the archives of the current
 * profile.
 *
 * Never throws: a missing game path or an unreadable INI must not break the Vortex
 * event handler that called it.
 */
function updateArchiveList(profile, api) {
  return withIniQueue(() => rewriteArchiveList(profile, api));
}

async function rewriteArchiveList(profile, api) {
  const state = api.store.getState();
  const removeDisabled = util.getSafe(state,
    ['settings', GAME_ID, SETTING_REMOVE_DISABLED], true);
  const shortenArchives = util.getSafe(state,
    ['settings', GAME_ID, SETTING_SHORTEN_ARCHIVES], true);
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

  const iniPath = customIniPathForApi(api);
  const iniName = path.basename(iniPath);

  // The rewrite edits an existing file rather than creating one, and a deployment
  // can arrive before the INI exists. createCustomINI is idempotent; call it
  // directly because this task already holds the queue.
  if (!(await createCustomINI(api))) return;

  let ini;
  try {
    ini = await parser.read(iniPath);
  } catch (err) {
    log('error', `Error parsing ${iniName}`, err);
    notifyIniError(api, 'fallout76-ini-read-error', `Error reading ${iniName}`, err);
    return;
  }

  // A hand-written or empty INI may have no Archive section at all.
  ini.data = ini.data || {};
  ini.data.Archive = ini.data.Archive || {};

  const archiveKey = findArchiveListKey(ini.data.Archive);
  const currentValue = ini.data.Archive[archiveKey];
  const nextValue = computeArchiveList({
    existing: currentValue,
    enabled,
    disabled,
    removeDisabled,
    priority: await readModOrder(),
  }).join(',');

  let finalValue = nextValue;
  if (shortenArchives && nextValue.length > 255) {
    finalValue = await shortenArchiveList(gamePath, nextValue);
    if (finalValue.length > 255) {
      log('warn', `sResourceArchive2List still exceeds 255 characters (${finalValue.length}) even after shortening.`);
      if (api && typeof api.sendNotification === 'function') {
        api.sendNotification({
          id: 'fallout76-archive-list-too-long',
          type: 'warning',
          title: 'Archive list is too long',
          message: `sResourceArchive2List exceeds 255 characters (${finalValue.length}) even with short names. Mods past the 255-character limit may not load.`,
        });
      }
    }
  } else if (!shortenArchives && nextValue.length > 255) {
    log('warn', `sResourceArchive2List exceeds 255 characters (${nextValue.length}) and shortening is disabled.`);
    if (api && typeof api.sendNotification === 'function') {
      api.sendNotification({
        id: 'fallout76-archive-list-shortening-disabled',
        type: 'warning',
        title: 'Archive list exceeds 255 characters',
        message: `sResourceArchive2List is ${nextValue.length} characters long and shortening is disabled. Enable "Shorten sResourceArchive2List when it is too long" in settings to prevent mods from failing to load.`,
      });
    }
  }

  // Rewriting an unchanged list would bump the file's timestamp for nothing, and
  // would report a write error for a file that is only locked for a moment. The
  // game already reads what it would read afterwards, so leave the file alone.
  // Cleanup still runs: a link from an earlier run may be unreferenced already
  // (shortening turned off after the list was written), and it is a no-op when
  // there is nothing to remove.
  if (String(currentValue || '') === finalValue) {
    await cleanupArchiveLinks(gamePath, finalValue);
    return;
  }

  ini.data.Archive[archiveKey] = finalValue;

  try {
    await backupIniOnce(iniPath);
    await writeIniAtomically(iniPath, ini);
    await cleanupArchiveLinks(gamePath, finalValue);
  } catch (err) {
    log('error', `Error updating ${iniName}`, err);
    notifyIniError(api, 'fallout76-ini-write-error', `Error updating ${iniName}`, err);
  }
}

/**
 * Shortest usable name for the n-th short link: base36 plus `.ba2` (`0.ba2` …
 * `z.ba2`, then `10.ba2`). Every character here is one the archive list does not
 * have to spend, and the list is capped at 255 characters.
 */
function shortArchiveName(index) {
  return index.toString(36) + '.ba2';
}

/**
 * Shortens sResourceArchive2List when it exceeds the game's ~255-character limit.
 *
 * The game truncates the INI value at 255 characters, so entries after that point
 * are silently ignored. To keep every archive loaded, we create hardlinks with short
 * names in the same folder and rewrite the list to reference the short names.
 *
 * Returns the comma-separated list of short archive names, or the original value
 * if nothing needed shortening (the caller only calls this when it is too long).
 *
 * The mapping between original and short names is stored in
 * Data/vortex_archive_links.json. It is also what marks a file as ours: only names
 * recorded there are ever removed, so a real .ba2 of the user's is left alone.
 *
 * Never throws: a missing folder or a failed link leaves the game running as before.
 */
async function shortenArchiveList(gamePath, archiveValue) {
  const dataPath = path.join(gamePath, 'Data');
  const linksPath = path.join(dataPath, 'vortex_archive_links.json');

  // Drop entries whose original file is gone (uninstalled mod) before reading the
  // mapping: they would otherwise get a short name for a link that cannot be made.
  let links = {};
  try {
    const raw = await fs.readFileAsync(linksPath, 'utf8');
    links = JSON.parse(raw);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', 'Could not read vortex archive links', err);
      return archiveValue;
    }
  }

  const entries = splitArchiveList(archiveValue)
    .map((entry) => entry.trim())
    .filter(Boolean);

  // Drop mapping entries whose original is no longer listed: their short links
  // would be orphaned on disk. The mapping is the ownership record, so only a name
  // it lists is removed.
  const wanted = new Set(entries.map((entry) => entry.toLowerCase()));
  const prunedLinks = {};
  for (const [original, shortName] of Object.entries(links)) {
    if (wanted.has(original.toLowerCase())) {
      prunedLinks[original] = shortName;
      continue;
    }
    try {
      await fs.removeAsync(path.join(dataPath, shortName));
    } catch (err) {
      if (err.code !== 'ENOENT') log('warn', `Could not remove stale link ${shortName}`, err);
    }
  }
  links = prunedLinks;

  // Assign short names. Reuse the existing name for a file that already had one so
  // disabling a mod in the middle doesn't renumber the others, then fill the gaps
  // with the first free index. A candidate that already exists on disk without being
  // in the mapping is skipped: it is somebody else's file, not ours to overwrite.
  // If an entry is already a short name (like 0.ba2, a.ba2, 10.ba2...), keep it
  // as-is - no hardlink needed. Only accept names matching our shortArchiveName pattern.
  const isShortName = (name) => /^[0-9a-z]{1,5}\.ba2$/i.test(name);
  const usedNames = new Set(Object.values(links));
  let nextIndex = 0;
  const nextLinks = {};
  for (const entry of entries) {
    if (links[entry]) {
      nextLinks[entry] = links[entry];
      continue;
    }
    if (isShortName(entry)) {
      nextLinks[entry] = entry;
      usedNames.add(entry);
      continue;
    }
    for (;;) {
      const candidate = shortArchiveName(nextIndex);
      nextIndex += 1;
      if (usedNames.has(candidate)) continue;
      let taken = false;
      try {
        await fs.statAsync(path.join(dataPath, candidate));
        taken = true;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      if (taken) continue;
      nextLinks[entry] = candidate;
      usedNames.add(candidate);
      break;
    }
  }

  // Create or update hardlinks.
  try {
    await fs.ensureDirAsync(dataPath);

    for (const [original, shortName] of Object.entries(nextLinks)) {
      const originalPath = path.join(dataPath, original);
      const shortPath = path.join(dataPath, shortName);

      try {
        await fs.statAsync(originalPath);
      } catch (err) {
        if (err.code === 'ENOENT') {
          log('warn', `Cannot link archive, missing file: ${original}`);
          delete nextLinks[original];
          continue;
        }
        throw err;
      }

      // Reuse an existing link if it is already the one we want; otherwise the name
      // is either not ours (never touched) or a link to an older original of this
      // same entry, which is replaced.
      let existing;
      try {
        existing = await fs.statAsync(shortPath);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      if (existing) {
        if (existing.nlink === 1) {
          log('warn', `Short archive name is taken by another file: ${shortName}`);
          // Can't create the hardlink, so don't claim this short name for this entry.
          delete nextLinks[original];
          continue;
        }
        await fs.removeAsync(shortPath);
      }

      // fs.linkAsync (hardlink).
      await fs.linkAsync(originalPath, shortPath);
    }
  } catch (err) {
    log('error', 'Could not create archive hardlinks', err);
    // Clean up any links we created this run.
    for (const shortName of Object.values(nextLinks)) {
      try { await fs.removeAsync(path.join(dataPath, shortName)); } catch {}
    }
    return archiveValue;
  }

  // Save mapping for later cleanup, then drop links whose original is missing.
  const savedLinks = {};
  for (const [original, shortName] of Object.entries(nextLinks)) {
    try {
      await fs.statAsync(path.join(dataPath, original));
      savedLinks[original] = shortName;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  try {
    await fs.writeFileAsync(linksPath, JSON.stringify(savedLinks, null, 2));
  } catch (err) {
    log('error', 'Could not save vortex archive links', err);
    // Non-fatal: links exist, just not persistent across restarts.
  }

  // Build the shortened list. An entry that could not be linked stays under its
  // own name; the game ignores the rest of the line from that point, so a missing
  // archive means it would not load either way.
  const shortList = entries.map((entry) => nextLinks[entry] || entry);
  return shortList.join(',');
}

/**
 * Cleans up short hardlinks that are no longer referenced in the current
 * archive list. Called after the INI is written.
 */
async function cleanupArchiveLinks(gamePath, archiveValue) {
  const dataPath = path.join(gamePath, 'Data');
  const linksPath = path.join(dataPath, 'vortex_archive_links.json');

  try {
    const raw = await fs.readFileAsync(linksPath, 'utf8');
    const links = JSON.parse(raw);
    // The list holds short names when it was shortened and original names when it
    // was left alone, so a link is stale when its short name is not listed either
    // way.
    const active = new Set(splitArchiveList(archiveValue).map((a) => a.toLowerCase()));

    // Keep links whose short name is still referenced; remove the rest.
    for (const [original, shortName] of Object.entries(links)) {
      if (!active.has(shortName.toLowerCase())) {
        try {
          await fs.removeAsync(path.join(dataPath, shortName));
          delete links[original];
        } catch (err) {
          if (err.code !== 'ENOENT') log('warn', `Could not remove stale link ${shortName}`, err);
        }
      }
    }

    if (Object.keys(links).length > 0) {
      await fs.writeFileAsync(linksPath, JSON.stringify(links, null, 2));
    } else {
      try { await fs.removeAsync(linksPath); } catch {}
    }
  } catch (err) {
    if (err.code !== 'ENOENT') log('warn', 'Could not clean up archive links', err);
  }
}

/**
 * Returns the profile that changed between two `persistent.profiles` snapshots, or
 * undefined when nothing changed.
 *
 * Vortex hands over whole state slices; identity comparison is enough because a
 * changed profile is recreated, not mutated. The snapshot holds every game's
 * profiles, so `gameId` narrows the answer: without it the first changed profile
 * wins, which is usually another game's and hides the one that matters. A profile
 * that exists only in `current` (a profile added or switched to) counts as changed.
 */
function getChangedProfile(previous, current, gameId) {
  if ((previous === undefined) || (current === undefined)) return undefined;

  for (const profileId of Object.keys(current)) {
    if (previous[profileId] === current[profileId]) continue;

    const profile = current[profileId];
    if (profile === undefined) continue;
    if (gameId !== undefined && util.getSafe(profile, ['gameId'], undefined) !== gameId) {
      continue;
    }
    return profile;
  }
  return undefined;
}

module.exports = {
  DEFAULT_CUSTOM_INI,
  ensureCustomINI,
  computeArchiveList,
  getBA2Mods,
  updateArchiveList,
  shortenArchiveList,
  cleanupArchiveLinks,
  getChangedProfile,
};
