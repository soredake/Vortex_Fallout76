'use strict';

// Text Chat support: lists HUD Mod Loader in Data/configuration/chatmod.ini while
// both mods are active.
//
// Text Chat (https://www.nexusmods.com/fallout76/mods/151) takes over the HUDMenu,
// so every other HUD mod has to load through HUD Mod Loader
// (https://www.nexusmods.com/fallout76/mods/3144) instead. Text Chat reads the list
// of loaders it should hand the HUD to from its own config file:
//
//   [hudModListSettings]
//   hudModList=hudmodloader
//
// HUD Mod Loader's own page states it as a step for Text Chat users ("Additional
// Steps for Text Chat Users", step 5). Without the entry HUD Mod Loader never runs
// and every HUD mod it should load stays invisible, which looks exactly like a
// broken mod.
//
// The file is Text Chat's: it holds the user's other chat settings, so only the
// hudModList value is edited. The key keeps whatever spelling and spacing it already
// has, the list keeps its separator, and a rewrite that changes nothing is skipped.
// Text Chat only writes the file on its first launch, and nothing here runs while the
// game is open, so the entry has to be written into a file Text Chat has not created
// yet: the add direction creates it, with just the setting it needs.
//
// The entry is added while both mods are enabled and removed once HUD Mod Loader is
// disabled or uninstalled: a stale list would ask Text Chat to load a loader that is
// not there. Vortex's own mod record settles both cases; Data/ is consulted only for
// a loader Vortex has no record of at all, such as one installed by hand, because
// stripping the entry that makes such a copy work would break a setup this extension
// cannot see.

const path = require('path');
const { fs, log, selectors, util } = require('vortex-api');

const { GAME_ID } = require('./game');
const { withFileQueue, writeTextAtomically } = require('./managed-file');

const CHATMOD_INI = 'chatmod.ini';
const CONFIGURATION_DIR = 'configuration';
const SECTION = 'hudModListSettings';
const KEY = 'hudModList';

// The mods involved, by Nexus mod id (`mod.attributes.modId`). A copy installed by
// hand has no id, so the archives each mod ships are the fallback.
const TEXT_CHAT_MOD_ID = '151';
const HUD_MOD_LOADER_MOD_ID = '3144';
const TEXT_CHAT_ARCHIVES = ['chatmod.ba2'];
const HUD_MOD_LOADER_ARCHIVES = ['hudmodloader.ba2'];

// The name Text Chat hands to its loader list.
const HUDMODLOADER_ENTRY = 'hudmodloader';

/** Splits a hudModList value into its trimmed, non-empty entries. */
function parseHudModList(value) {
  return String(value === undefined || value === null ? '' : value)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Whether an entry is the HUD Mod Loader, regardless of case and a .swf suffix. */
function isHudmodloaderEntry(entry) {
  return String(entry || '').trim().toLowerCase().replace(/\.swf$/, '') === HUDMODLOADER_ENTRY;
}

/*
 * The file itself.
 *
 * Text Chat accepts Windows and Unix line endings, the file may carry a BOM, and a
 * rewrite that changes nothing else must not churn it, so the document keeps all
 * three. The same rules as Data/hudmodloader.ini in lib/hudmodloader.js.
 */
function readIni(content) {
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

function writeIni(doc, lines) {
  const body = lines.join(doc.eol)
    + ((doc.endsWithNewline && (lines.length > 0)) ? doc.eol : '');
  return (doc.hasBom ? '\uFEFF' : '') + body;
}

/** The section a line opens, or undefined when it is not a header. */
function sectionOfLine(line) {
  const match = /^\s*\[([^\]]*)\]/.exec(line);
  return match ? match[1].trim().toLowerCase() : undefined;
}

/**
 * Where the settings section starts and ends, as line indexes.
 *
 * `end` is the index of the first line after the section (a header or the end of the
 * file), so a missing key can be added where the section's other settings are.
 */
function findSection(lines) {
  const start = lines.findIndex((line) => sectionOfLine(line) === SECTION.toLowerCase());
  if (start === -1) return undefined;

  let end = start + 1;
  while (end < lines.length && sectionOfLine(lines[end]) === undefined) end++;

  return { start, end };
}

/**
 * The hudModList line of the settings section, split into the text before and after
 * the value, so an edit keeps the key's spelling and the spacing around `=`.
 *
 * Only a line inside [hudModListSettings] counts: a same-named key elsewhere in the
 * file belongs to a different feature.
 */
function findSettingLine(lines, section) {
  if (section === undefined) return undefined;

  for (let index = section.start + 1; index < section.end; index++) {
    const match = /^(\s*hudModList\s*=\s*)(.*?)(\s*)$/i.exec(lines[index]);
    if (match) {
      return { index, prefix: match[1], value: match[2], suffix: match[3] };
    }
  }

  return undefined;
}

/** The separator an existing list uses, so an edit grows it rather than restyles it. */
function listSeparator(value) {
  return /,\s/.test(String(value || '')) ? ', ' : ',';
}

/**
 * The index to insert a new line at, at the end of a section's content.
 *
 * Trailing blank lines inside the section stay where they are, so the new setting
 * joins the settings rather than following the separator space.
 */
function appendIndex(lines, section) {
  let index = section.end;
  while (index > section.start + 1 && lines[index - 1].trim() === '') index--;
  return index;
}

/**
 * Adds `hudmodloader` to the list, at the end.
 *
 * An entry that is already there - in any case, with or without the .swf - is the
 * same loader, so nothing is written and the content comes back unchanged, which
 * lets the caller skip the write.
 *
 * Pure, which lets the behaviour be tested outside Vortex (test/chatmod.test.js).
 */
function addHudmodloader(content) {
  const doc = readIni(content);
  const section = findSection(doc.lines);
  const setting = findSettingLine(doc.lines, section);

  if (setting === undefined) {
    const line = `${KEY}=${HUDMODLOADER_ENTRY}`;
    if (section === undefined) {
      doc.lines.push(`[${SECTION}]`, line);
    } else {
      doc.lines.splice(appendIndex(doc.lines, section), 0, line);
    }
    return { content: writeIni(doc, doc.lines), added: true };
  }

  const entries = parseHudModList(setting.value);
  if (entries.some(isHudmodloaderEntry)) return { content, added: false };

  doc.lines[setting.index] = setting.prefix
    + entries.concat(HUDMODLOADER_ENTRY).join(listSeparator(setting.value))
    + setting.suffix;

  return { content: writeIni(doc, doc.lines), added: true };
}

/**
 * Removes `hudmodloader` from the list and leaves every other entry alone.
 *
 * The key itself stays, even when the list becomes empty: Text Chat generates the
 * file with that key, and an absent key is a different thing from an empty list.
 */
function removeHudmodloader(content) {
  const doc = readIni(content);
  const setting = findSettingLine(doc.lines, findSection(doc.lines));
  if (setting === undefined) return { content, removed: false };

  const entries = parseHudModList(setting.value);
  const kept = entries.filter((entry) => !isHudmodloaderEntry(entry));
  if (kept.length === entries.length) return { content, removed: false };

  doc.lines[setting.index] = setting.prefix
    + kept.join(listSeparator(setting.value))
    + setting.suffix;

  return { content: writeIni(doc, doc.lines), removed: true };
}

/** The Nexus mod id recorded on an install, as a string. */
function nexusModIdOf(mod) {
  const modId = util.getSafe(mod, ['attributes', 'modId'], undefined);
  return modId === undefined || modId === null ? undefined : String(modId);
}

/** The archives an install deploys, as lower-case base names. */
function archiveNamesOf(mod) {
  const archives = util.getSafe(mod, ['attributes', 'ba2archives'], undefined);
  if (!Array.isArray(archives)) return [];
  return archives
    .filter((archive) => typeof archive === 'string')
    .map((archive) => path.basename(String(archive).replace(/\\/g, '/')).toLowerCase());
}

/** Whether an installed mod is one of the given Nexus mods or ships one of its archives. */
function isOneOf(mod, modId, archives) {
  if (nexusModIdOf(mod) === modId) return true;
  const names = archiveNamesOf(mod);
  return archives.some((archive) => names.includes(archive));
}

/** Whether a mod record is Text Chat, by its Nexus id or by the archive it ships. */
function isTextChatMod(mod) {
  return isOneOf(mod, TEXT_CHAT_MOD_ID, TEXT_CHAT_ARCHIVES);
}

/** Whether a mod record is HUD Mod Loader, by its Nexus id or by the archive it ships. */
function isHudModLoaderMod(mod) {
  return isOneOf(mod, HUD_MOD_LOADER_MOD_ID, HUD_MOD_LOADER_ARCHIVES);
}

/** The file name of an archive, whatever folder it is in. */
function archiveBaseName(name) {
  return path.basename(String(name === undefined || name === null ? '' : name)
    .replace(/\\/g, '/')).toLowerCase();
}

/** Whether an archive is one Text Chat ships, by file name. */
function isTextChatArchive(name) {
  return TEXT_CHAT_ARCHIVES.includes(archiveBaseName(name));
}

/** Whether an archive is one HUD Mod Loader ships, by file name. */
function isHudModLoaderArchive(name) {
  return HUD_MOD_LOADER_ARCHIVES.includes(archiveBaseName(name));
}

function hasEnabledMod(state, profile, modId, archives) {
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  const modState = util.getSafe(profile, ['modState'], {});

  for (const key of Object.keys(modState)) {
    if (!util.getSafe(modState, [key, 'enabled'], false)) continue;
    // modState can outlive the mod record (an uninstalled mod): nothing to find then.
    const mod = mods[key];
    if (mod && isOneOf(mod, modId, archives)) return true;
  }

  return false;
}

/** Whether any installed mod record is HUD Mod Loader, enabled or not. */
function hasHudModLoaderMod(state) {
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  return Object.values(mods || {})
    .some((mod) => mod && isOneOf(mod, HUD_MOD_LOADER_MOD_ID, HUD_MOD_LOADER_ARCHIVES));
}

/**
 * Whether HUD Mod Loader is enabled while Text Chat is enabled too.
 *
 * Both have to be active in the given profile: the entry is what lets HUD Mod Loader
 * run at all, and Text Chat is the mod that reads it. A disabled mod is still
 * installed but not deployed, so it does not count.
 */
function hudLoaderNeedsTextChat(state, profile) {
  return hasEnabledMod(state, profile, TEXT_CHAT_MOD_ID, TEXT_CHAT_ARCHIVES)
    && hasEnabledMod(state, profile, HUD_MOD_LOADER_MOD_ID, HUD_MOD_LOADER_ARCHIVES);
}

/** Data/configuration/chatmod.ini of the managed game installation, if it is known. */
function chatmodIniPath(state) {
  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  return typeof gamePath === 'string' && gamePath.length > 0
    ? path.join(gamePath, 'Data', CONFIGURATION_DIR, CHATMOD_INI)
    : undefined;
}

/** The profile of the active game, if Fallout 76 is the game being managed. */
function activeProfile(state) {
  const profileId = selectors.activeProfileId(state);
  const profile = util.getSafe(state, ['persistent', 'profiles', profileId], undefined);
  return profile && profile.gameId === GAME_ID ? profile : undefined;
}

/**
 * Whether the entry has to leave the list.
 *
 * HUD Mod Loader is enabled: never.
 *
 * Vortex has a record of it and it is not enabled: yes, whether the user disabled it
 * or uninstalled it - that is exactly what the entry must not point at any more.
 *
 * Vortex has no record of it at all: only when Data/ holds no copy either. A loader
 * installed by hand does not appear in Vortex's mod list, and stripping the entry
 * that makes that copy work would break a setup this extension cannot see.
 */
async function hudModLoaderShouldLeaveList(state, profile) {
  if (hasEnabledMod(state, profile, HUD_MOD_LOADER_MOD_ID, HUD_MOD_LOADER_ARCHIVES)) {
    return false;
  }

  if (hasHudModLoaderMod(state)) return true;

  return !(await hudModLoaderArchivePresent(state));
}

/**
 * Whether HUD Mod Loader's archive is deployed in Data/.
 *
 * A mod installed by hand deploys the archive itself and never appears in Vortex's
 * mod list, so the file is the only way to tell it from a loader that is gone.
 * When Data/ cannot be read the answer is "present": leaving a stale entry alone is
 * recoverable on the next refresh, deleting a working user's entry is not.
 */
async function hudModLoaderArchivePresent(state) {
  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  if (typeof gamePath !== 'string' || gamePath.length === 0) return true;

  try {
    const entries = await fs.readdirAsync(path.join(gamePath, 'Data'));
    return entries.some((entry) => HUD_MOD_LOADER_ARCHIVES.includes(entry.toLowerCase()));
  } catch (err) {
    return true;
  }
}

/**
 * Reports an INI problem as an error notification. Without it the only trace of a
 * failure is the Vortex log, which looks exactly like "HUD Mod Loader does not work".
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
    message: `${detail}. HUD Mod Loader may not load with Text Chat until this is fixed.`,
  });
}

/**
 * Reads Data/configuration/chatmod.ini, hands its content to `edit` and writes the
 * result back only when it changed. Resolves to what `edit` returned, or undefined
 * when the file could not be read or written.
 *
 * Reads and writes are queued per file (a deployment, a profile switch and a startup
 * can each ask for a refresh at once) and the write goes through a temporary file,
 * because this file belongs to Text Chat and the user.
 *
 * `create` decides what a missing file means. Text Chat only writes its own config
 * on its first launch, and nothing here runs while the game is open, so a user who
 * installs both mods and starts the game once would otherwise never get the entry:
 * the add direction treats the missing file as empty and creates it. The removal
 * direction never creates one, and never writes an empty file over a file it could
 * not read.
 */
function editChatmodIni(api, edit, { create = false } = {}) {
  const iniFile = chatmodIniPath(api.store.getState());
  if (iniFile === undefined) return Promise.resolve(undefined);

  return withFileQueue(iniFile, () => editChatmodIniNow(api, iniFile, edit, create));
}

async function editChatmodIniNow(api, iniFile, edit, create) {
  let content;
  let missing = false;
  try {
    content = await fs.readFileAsync(iniFile, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', `Could not read ${CHATMOD_INI}`, err);
      notifyIniError(api, 'fallout76-chatmod-read-error',
        `Could not read ${CHATMOD_INI}`, err);
      return undefined;
    }
    if (!create) return undefined;
    missing = true;
    content = '';
  }

  // The game creates Data/configuration/ with the file, so a missing file may come
  // with a missing folder; only the creating direction may make it.
  if (missing) {
    try {
      await fs.ensureDirAsync(path.dirname(iniFile));
    } catch (err) {
      log('error', `Could not create the folder for ${CHATMOD_INI}`, err);
      notifyIniError(api, 'fallout76-chatmod-write-error',
        `Could not create ${CHATMOD_INI}`, err);
      return undefined;
    }
  }

  const result = edit(content);
  if (result.content !== content) {
    try {
      await writeTextAtomically(iniFile, result.content);
    } catch (err) {
      log('error', `Could not update ${CHATMOD_INI}`, err);
      notifyIniError(api, 'fallout76-chatmod-write-error',
        `Could not update ${CHATMOD_INI}`, err);
      return undefined;
    }
  }

  return result;
}

/**
 * Keeps `hudmodloader` in Text Chat's loader list exactly while both mods are
 * enabled.
 *
 * Runs on startup, when the profile changes, and after a deployment. Never throws.
 */
async function updateChatmodIni(api) {
  const state = api.store.getState();
  const profile = activeProfile(state);
  if (!profile) return;

  const required = hudLoaderNeedsTextChat(state, profile);
  // Removing is the risky direction: a loader installed by hand is not in Vortex's
  // mod list, so its archive in Data/ is what says whether it is still there.
  if (!required && !(await hudModLoaderShouldLeaveList(state, profile))) return;

  const result = await editChatmodIni(api, (content) => (required
    ? addHudmodloader(content)
    : removeHudmodloader(content)), { create: required });

  if (result && result.added) {
    log('info', `Added ${HUDMODLOADER_ENTRY} to hudModList in ${CHATMOD_INI}`);
  }
  if (result && result.removed) {
    log('info', `Removed ${HUDMODLOADER_ENTRY} from hudModList in ${CHATMOD_INI}`);
  }
}

module.exports = {
  CHATMOD_INI,
  HUDMODLOADER_ENTRY,
  parseHudModList,
  addHudmodloader,
  removeHudmodloader,
  hudLoaderNeedsTextChat,
  chatmodIniPath,
  updateChatmodIni,
  isTextChatMod,
  isHudModLoaderMod,
  isTextChatArchive,
  isHudModLoaderArchive,
};
