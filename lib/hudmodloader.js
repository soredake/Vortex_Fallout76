'use strict';

// HUDModLoader support: keeps Data/hudmodloader.ini in step with the installed mods.
//
// HUDModLoader (https://www.nexusmods.com/fallout76/mods/3144) loads every HUD
// widget whose name is listed in Data/hudmodloader.ini: one widget per line, no
// section headers. A widget is an .swf a mod ships directly inside
// Data/interface/ that either embeds the HUDTools classes (`SharedHUDTools` and its
// Shared API dependencies) or asserts `requires-HUDMenu-host!` because it needs the
// loader's HUDMenu host; its line is that file's name without the extension
// (`interface/76RadioHud.swf` is the `76RadioHud` line). The check keeps the game's
// own interface SWFs, which share the prerequisite classes, out of the list.
// HUDModLoader appends
// `.swf` to a line that has none (hudmodloader/LoaderHelper.as in
// https://github.com/GitCrazy-wc/hudmodloader), which is why the extension is
// left out: it matches the names HUDModLoader ships in its own ini.
//
// The .swf arrives either loose in the mod archive (.zip/.7z) or inside one of the
// mod's .ba2 archives, so both are read (lib/ba2.js for the archives). A mod
// installed through Vortex never adds itself to that file: the installer records
// the names on the mod as the `hudwidgets` attribute, and lib/migration.js fills
// that attribute in once for mods installed by an earlier version. A new HUD mod
// therefore works without an extension update.
//
// HUDModLoader ships its own hudmodloader.ini with a line for every mod it knows,
// and a deployment copies that file back into Data/. Deleting a line once would not
// stick, so the widget names of an uninstalled mod are remembered in the extension
// settings (`hudModLoaderPrunedLines`) and removed again after every deployment
// until the mod is installed again. A disabled mod is still installed, so its names
// are removed from its own record while it stays disabled. Lines this module knows
// nothing about — the shipped lines of mods that are not installed, hand-written
// entries, other HUD loaders — are never touched.

const path = require('path');
const { fs, log, selectors, util } = require('vortex-api');

const { GAME_ID, SETTING_HUDMODLOADER_PRUNED, SET_HUDMODLOADER_PRUNED } = require('./game');
const { isTextChatArchive } = require('./chatmod');
const { readEntries } = require('./ba2');
const { isHudModLoaderWidget } = require('./swf');
const { withFileQueue, writeTextAtomically } = require('./managed-file');

const HUDMODLOADER_INI = 'hudmodloader.ini';
const INTERFACE_DIR = 'interface';
const SWF_EXT = '.swf';

// SWFs that are a HUD framework itself, not a widget a mod provides: the loader,
// its modder utilities, the game's HUD menu, and the text-chat HUD (which loads
// HUDModLoader itself). Listing one of them would make HUDModLoader load a second
// copy of the framework as a child.
const RESERVED_WIDGET_NAMES = ['hudmodloader', 'hudtools', 'hudmenu', 'chatmod'];

// mapmenu.swf replaces the game's map menu (UniMap conflicts with other mods that
// replace it); it is not a HUDModLoader widget and must not be loaded as an overlay.
const NON_WIDGET_NAMES = ['mapmenu'];

// Text Chat (https://www.nexusmods.com/fallout76/mods/151) is the mod that hands the
// HUD to HUDModLoader, so nothing it ships is a widget: its own SWFs are the host the
// loader plugs into, and its `interface/hudmenu.swf` is the menu the loader loads into.
// Its SWFs carry the HUDTools classes because the game's HUD does, so the ActionScript
// check alone would list them. Its SWFs are skipped by name and its archive wholesale.
const TEXT_CHAT_SWF_NAMES = ['textchat', 'textchatmenu'];

/** Base name of a path, whatever separators it uses. */
function baseName(entry) {
  return path.basename(String(entry || '').replace(/\\/g, '/'));
}

/** Whether an SWF belongs to Text Chat rather than to a HUDModLoader widget. */
function isTextChatSwf(name) {
  return TEXT_CHAT_SWF_NAMES.includes(normalizeHudName(baseName(name)));
}

// "76RadioHud.swf" and "HUD Condition - Armor and weapon" -> "76radiohud" and
// "hudconditionarmorandweapon". Used to compare names regardless of case, spaces,
// punctuation and a trailing .swf, so a hand-written or older line that has the
// extension is the same widget and is never duplicated.
function normalizeHudName(value) {
  return String(value || '').trim().toLowerCase()
    .replace(/\.swf$/, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * The hudmodloader.ini line one Data-relative path would provide, or undefined.
 *
 * A widget has to be an SWF directly inside `interface/`: HUDModLoader loads a line
 * relative to its own SWF, which lives in `interface/`, so a file in a subfolder
 * could not be loaded by its name. The line is the file name without the .swf
 * extension. Reserved framework SWFs and game interface replacements are left out.
 *
 * This is only the path half of the rule; whether the file is a HUDTools widget is
 * decided from its ActionScript (`widgetNamesFromSwfEntries`), because the game's
 * own interface SWFs have the same location and share many of the same classes.
 */
function widgetNameFromPath(entry) {
  const normalizedPath = String(entry || '').replace(/\\/g, '/');
  const parts = normalizedPath.split('/');
  if (parts.length !== 2) return undefined;
  if (parts[0].toLowerCase() !== INTERFACE_DIR) return undefined;
  if (!parts[1].toLowerCase().endsWith(SWF_EXT)) return undefined;

  const name = parts[1].slice(0, -SWF_EXT.length);
  const key = normalizeHudName(name);
  if (key.length === 0 || RESERVED_WIDGET_NAMES.includes(key)
    || NON_WIDGET_NAMES.includes(key) || isTextChatSwf(name)) return undefined;

  return name;
}

/** Candidate widget lines from a list of Data-relative paths, without duplicates. */
function widgetNamesFromEntries(entries) {
  const names = [];
  const seen = new Set();

  for (const entry of entries || []) {
    const name = widgetNameFromPath(entry);
    if (name === undefined) continue;
    const key = normalizeHudName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }

  return names;
}

/**
 * Widget names provided by SWF bytes, as `[{ path, data }]` where `path` is
 * Data-relative.
 *
 * A file counts only when it is an `interface/*.swf` and its ActionScript is a
 * HUDModLoader widget: it embeds the HUDTools classes or asserts that it requires a
 * HUDMenu host. The game's own interface SWFs also live there and share the
 * prerequisite classes, so the location alone is not enough (see lib/swf.js).
 */
function widgetNamesFromSwfEntries(entries) {
  const names = [];
  const seen = new Set();

  for (const entry of entries || []) {
    const name = widgetNameFromPath(entry.path);
    if (name === undefined) continue;
    if (!isHudModLoaderWidget(entry.data)) continue;

    const key = normalizeHudName(name);
    if (seen.has(key)) continue;

    seen.add(key);
    names.push(name);
  }

  return names;
}

/**
 * Widget names provided by one .ba2 file.
 *
 * Only the `interface/*.swf` entries are read, and only those whose bytes carry the
 * HUDTools classes are listed. A failed read is not an error here: the installer has
 * already told the user about a damaged or unreadable archive (see lib/ba2.js), and
 * an archive this module cannot read simply contributes no names.
 */
function widgetNamesFromArchive(filePath) {
  if (isTextChatArchive(filePath)) return [];

  const read = readEntries(filePath,
    (entryPath) => widgetNameFromPath(entryPath) !== undefined);
  if (!read.ok) return [];

  return widgetNamesFromSwfEntries(read.entries);
}

/** A name as a hudmodloader.ini line: trimmed, without a trailing .swf. */
function hudLineForName(name) {
  return String(name).trim().replace(/\.swf$/i, '');
}

/**
 * The widget names recorded on a mod by the installer or the migration.
 *
 * Recorded names are bare, but a mod installed while an earlier build stored
 * `Name.swf` is normalised here, so every consumer sees the line it would write.
 */
function hudWidgetsOf(mod) {
  const widgets = util.getSafe(mod, ['attributes', 'hudwidgets'], undefined);
  if (!Array.isArray(widgets)) return [];
  return widgets
    .filter((name) => typeof name === 'string')
    .map(hudLineForName)
    .filter((name) => {
      const key = normalizeHudName(name);
      return key.length > 0 && !RESERVED_WIDGET_NAMES.includes(key)
        && !NON_WIDGET_NAMES.includes(key) && !isTextChatSwf(name);
    });
}

/*
 * The file itself.
 *
 * The format is one name per line. Everything here preserves how the file was
 * written — line endings, a BOM and the trailing newline — because HUDModLoader
 * accepts Windows and Unix line endings and the file may have been written or
 * edited on either, and because a rewrite that changes nothing else should not
 * churn the user's file. A file saved with lone carriage returns (an old Mac
 * editor) is kept in those as well.
 */
function readHudIni(content) {
  const hasBom = content.charCodeAt(0) === 0xFEFF;
  const body = hasBom ? content.slice(1) : content;
  const lines = body.length > 0 ? body.split(/\r\n|\r|\n/) : [];
  const endsWithNewline = /[\r\n]$/.test(body);
  // A trailing newline produces an empty last element, which is not a line.
  if (endsWithNewline) lines.pop();

  return {
    hasBom,
    eol: body.includes('\r\n') ? '\r\n' : (body.includes('\r') ? '\r' : '\n'),
    endsWithNewline,
    lines,
  };
}

function writeHudIni(doc, lines) {
  const body = lines.join(doc.eol)
    + ((doc.endsWithNewline && (lines.length > 0)) ? doc.eol : '');
  return (doc.hasBom ? '\uFEFF' : '') + body;
}

/**
 * Adds widget names that are not in the file yet.
 *
 * Everything already there stays byte-for-byte: shipped lines, hand-written lines,
 * duplicates and their spelling. Returns the original string when nothing is new,
 * so the caller can skip the write.
 *
 * Pure, which lets the behaviour be tested outside Vortex (test/hudmodloader.test.js).
 */
function addHudLines(content, linesToAdd) {
  const doc = readHudIni(content);
  const present = new Set(doc.lines.map(normalizeHudName));
  const added = [];

  for (const line of linesToAdd) {
    const key = normalizeHudName(line);
    if (key.length === 0 || present.has(key)) continue;
    doc.lines.push(line);
    present.add(key);
    added.push(line);
  }

  return { content: added.length ? writeHudIni(doc, doc.lines) : content, added };
}

/**
 * Removes the given widget names from the file, and nothing else.
 *
 * Matching ignores case, spaces and punctuation, like `addHudLines`. Lines that are
 * not named stay untouched.
 */
function removeHudLines(content, linesToRemove) {
  const doc = readHudIni(content);
  const targets = new Set(linesToRemove.map(normalizeHudName));
  const removed = [];

  const kept = doc.lines.filter((line) => {
    if (!targets.has(normalizeHudName(line))) return true;
    removed.push(line.trim());
    return false;
  });

  return { content: removed.length ? writeHudIni(doc, kept) : content, removed };
}

/**
 * Brings the widget list in line with the installed mods: adds the names of
 * enabled mods and drops the names remembered for uninstalled ones.
 *
 * A remembered name that an enabled mod requires again (the mod was reinstalled)
 * is not removed.
 *
 * Pure, so the rule can be tested without Vortex.
 */
function reconcileHudLines(content, requiredLines, prunedLines) {
  const required = new Set(requiredLines.map(normalizeHudName));
  const toRemove = prunedLines.filter((line) => !required.has(normalizeHudName(line)));

  const removed = removeHudLines(content, toRemove);
  const added = addHudLines(removed.content, requiredLines);

  return {
    content: added.content,
    added: added.added,
    removed: removed.removed,
  };
}

/**
 * Widget names of mods that are installed but not enabled in the active profile.
 *
 * A deployment only puts enabled mods into Data/, so a disabled mod's widget is not
 * there and must not be named in hudmodloader.ini: HUDModLoader would only try to
 * load a file that is not deployed. The names come from the install's own
 * `hudwidgets` attribute, so a line HUDModLoader ships for a mod that is not
 * installed at all is not touched.
 */
function getInactiveHudLines(state, profile) {
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  const modState = util.getSafe(profile, ['modState'], {});
  const lines = [];
  const seen = new Set();

  for (const [modId, mod] of Object.entries(mods || {})) {
    if (!mod) continue;
    if (util.getSafe(modState, [modId, 'enabled'], false)) continue;

    for (const line of hudWidgetsOf(mod)) {
      const key = normalizeHudName(line);
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      lines.push(line);
    }
  }

  return lines;
}

/** Widget names required by all mods that are installed and enabled in a profile. */
function getRequiredHudLines(state, profile) {
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  const modState = util.getSafe(profile, ['modState'], {});
  const lines = [];
  const seen = new Set();

  for (const modId of Object.keys(modState)) {
    if (!util.getSafe(modState, [modId, 'enabled'], false)) continue;
    // modState can outlive the mod record (an uninstalled mod): nothing to add then.
    const mod = mods[modId];
    if (!mod) continue;

    for (const line of hudWidgetsOf(mod)) {
      const key = normalizeHudName(line);
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      lines.push(line);
    }
  }

  return lines;
}

/** Data/hudmodloader.ini of the managed game installation, if it is known. */
function hudModLoaderIniPath(state) {
  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  return typeof gamePath === 'string' && gamePath.length > 0
    ? path.join(gamePath, 'Data', HUDMODLOADER_INI)
    : undefined;
}

/** The profile of the active game, if Fallout 76 is the game being managed. */
function activeProfile(state) {
  const profileId = selectors.activeProfileId(state);
  const profile = util.getSafe(state, ['persistent', 'profiles', profileId], undefined);
  return profile && profile.gameId === GAME_ID ? profile : undefined;
}

/** The widget names remembered for uninstalled mods, as stored in the settings. */
function getPrunedHudLines(state) {
  const pruned = util.getSafe(state,
    ['settings', GAME_ID, SETTING_HUDMODLOADER_PRUNED], []);
  return Array.isArray(pruned) ? pruned.filter((line) => typeof line === 'string') : [];
}

/**
 * Reports an INI problem as an error notification. Without it the only trace of a
 * failure is the Vortex log, which looks exactly like "the HUD mod is installed
 * but does not load".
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
    message: `${detail}. HUD mods may not load until this is fixed.`,
  });
}

/**
 * Reads Data/hudmodloader.ini, hands its content to `edit` and writes the result
 * back only when it changed. Resolves to what `edit` returned, or undefined when
 * the file does not exist or could not be read or written.
 *
 * Reads and writes are queued per file (a deployment, a profile switch and a
 * startup can each ask for a refresh at once) and the write goes through a
 * temporary file, because this file belongs to the user and to HUDModLoader.
 *
 * The file is never created: HUDModLoader (or the user) owns it, and a missing file
 * means the loader is not installed or not deployed, so there is nothing to manage.
 */
function editHudModLoaderIni(api, edit) {
  const iniFile = hudModLoaderIniPath(api.store.getState());
  if (iniFile === undefined) return Promise.resolve(undefined);

  return withFileQueue(iniFile, () => editHudModLoaderIniNow(api, iniFile, edit));
}

async function editHudModLoaderIniNow(api, iniFile, edit) {
  let content;
  try {
    content = await fs.readFileAsync(iniFile, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', `Could not read ${HUDMODLOADER_INI}`, err);
      notifyIniError(api, 'fallout76-hudmodloader-read-error',
        `Could not read ${HUDMODLOADER_INI}`, err);
    }
    return undefined;
  }

  const result = edit(content);
  if (result.content !== content) {
    try {
      await writeTextAtomically(iniFile, result.content);
    } catch (err) {
      log('error', `Could not update ${HUDMODLOADER_INI}`, err);
      notifyIniError(api, 'fallout76-hudmodloader-write-error',
        `Could not update ${HUDMODLOADER_INI}`, err);
      return undefined;
    }
  }

  return result;
}

/**
 * Makes sure every installed and enabled mod is listed in Data/hudmodloader.ini,
 * and that the names of uninstalled mods are not.
 *
 * Runs on startup, when the profile changes, and after a deployment (a deployment
 * overwrites the file with the copy that ships with HUDModLoader). Never throws.
 */
async function updateHudModLoaderIni(api) {
  const state = api.store.getState();
  const profile = activeProfile(state);
  if (!profile) return;

  const requiredLines = getRequiredHudLines(state, profile);
  // Uninstalled mods are remembered while their record still exists; a disabled
  // mod still has one, so its names are read from there.
  // mapmenu and Text Chat's own SWFs may already be in this file from an older scan
  // that treated every interface SWF with the HUDTools classes as a widget. Remove
  // them once, even though their old attributes are now filtered, so the invalid
  // loader entry cannot keep breaking the game UI.
  const removableLines = getPrunedHudLines(state)
    .concat(getInactiveHudLines(state, profile), NON_WIDGET_NAMES, TEXT_CHAT_SWF_NAMES);

  const result = await editHudModLoaderIni(api,
    (content) => reconcileHudLines(content, requiredLines, removableLines));

  if (result && result.added.length > 0) {
    log('info', `Added HUD mod(s) to ${HUDMODLOADER_INI}: ${result.added.join(', ')}`);
  }
  if (result && result.removed.length > 0) {
    log('info', `Removed HUD mod(s) from ${HUDMODLOADER_INI}: ${result.removed.join(', ')}`);
  }
}

/**
 * Remembers the widget names of mods Vortex is about to uninstall.
 *
 * Runs on `will-remove-mods`, while the mod records still exist. A replacement
 * (update or reinstall) keeps the mod, so only its files change and nothing is
 * remembered. The names go into the extension settings so they survive a Vortex
 * restart and every later deployment of HUDModLoader's own ini.
 */
function captureHudLinesForRemoval(api, gameId, modIds, options) {
  if (gameId !== GAME_ID) return;
  if (options && options.willBeReplaced === true) return;
  if (!Array.isArray(modIds) || modIds.length === 0) return;

  const state = api.store.getState();
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  const captured = [];

  for (const modId of modIds) {
    const mod = mods[modId];
    if (!mod) continue;
    captured.push(...hudWidgetsOf(mod));
  }
  if (captured.length === 0) return;

  const seen = new Set(getPrunedHudLines(state).map(normalizeHudName));
  const pruned = getPrunedHudLines(state);
  for (const line of captured) {
    const key = normalizeHudName(line);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    pruned.push(line);
  }

  api.store.dispatch({ type: SET_HUDMODLOADER_PRUNED, payload: pruned });
}

module.exports = {
  HUDMODLOADER_INI,
  RESERVED_WIDGET_NAMES,
  normalizeHudName,
  widgetNameFromPath,
  widgetNamesFromEntries,
  widgetNamesFromSwfEntries,
  widgetNamesFromArchive,
  hudWidgetsOf,
  addHudLines,
  removeHudLines,
  reconcileHudLines,
  getRequiredHudLines,
  getInactiveHudLines,
  getPrunedHudLines,
  hudModLoaderIniPath,
  updateHudModLoaderIni,
  captureHudLinesForRemoval,
};
