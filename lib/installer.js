'use strict';

const path = require('path');
const { fs, log, util } = require('vortex-api');

const {
  ARCHIVE_EXT,
  GAME_ID,
  SETTING_KEEP_INI_ON_UPDATE,
  STANDARD_DATA_DIRS,
} = require('./game');
const { isIniFile, readIniToKeep, rememberIniForget } = require('./ini-rescue');

// File extensions that mean "this folder holds a mod root", used only to decide
// whether a single top-level folder is a packaging wrapper. `.ini` is deliberately
// absent: a config file alone is not evidence of a mod root, and treating it as one
// flattened `ModName/config.ini` into Data/ and lost the folder the mod expected.
const MOD_ROOT_EXTENSIONS = ['.ba2', '.esm', '.esp', '.cdx'];

// Id of the checkbox in the reinstall dialog.
const OVERWRITE_INI_CHECKBOX = 'overwriteIniFiles';

function isDirectoryEntry(file) {
  return file.endsWith('/') || file.endsWith('\\');
}

/**
 * Normalizes a destination path inside the game's Data/ folder.
 *
 * - Leading slashes are dropped: archives must land inside Data/, never above it.
 * - Leading "Data/" folders are stripped (repeatedly, for Data/Data/) so files
 *   don't end up in Data/Data/.
 * - "<wrapper>/Data/..." loses both levels, unless the top folder is a standard
 *   Data subfolder name (then it is real game content, not a wrapper).
 */
function sanitizeDestination(file) {
  let clean = file.replace(/^[\\/]+/, '');

  while (/^data[\\/]/i.test(clean)) {
    clean = clean.replace(/^data[\\/]/i, '');
  }

  const wrapperMatch = clean.match(/^([^\\/]+)[\\/]data[\\/](.*)$/i);
  if (wrapperMatch) {
    const topFolder = wrapperMatch[1].toLowerCase();
    if (!STANDARD_DATA_DIRS.includes(topFolder)) {
      clean = wrapperMatch[2];
      while (/^data[\\/]/i.test(clean)) {
        clean = clean.replace(/^data[\\/]/i, '');
      }
    }
  }

  return clean;
}

/**
 * Detects a single top-level wrapper folder (e.g. "SmootherFishing/SmootherFishing.ba2"),
 * where the whole mod lives inside one folder that is neither "Data" nor a standard
 * Data subfolder (interface, meshes, ...). Returns the lowercase folder name to strip,
 * or undefined when the archive doesn't match this layout.
 *
 * A top-level folder only counts as a removable wrapper when its root level looks
 * like a mod root: a content file (.ba2/.esm/.cdx/.ini) directly inside it, or a
 * standard Data subfolder under it. Folders containing only non-standard subfolders
 * are functional runtime directories (e.g. XSCAL/Plugins/..., which the XSCAL loader
 * expects at Data\XSCAL\Plugins) and must be kept.
 */
function detectWrapperFolder(files) {
  const topLevel = new Set();
  for (const f of files) {
    if (isDirectoryEntry(f)) continue;
    const normalized = f.replace(/\\/g, '/');
    const sepIdx = normalized.indexOf('/');
    if (sepIdx === -1) continue; // files at the archive root stay at the root
    topLevel.add(normalized.slice(0, sepIdx).toLowerCase());
  }

  if (topLevel.size !== 1) return undefined;

  const wrapper = [...topLevel][0];
  if (wrapper === 'data' || STANDARD_DATA_DIRS.includes(wrapper)) return undefined;

  for (const f of files) {
    if (isDirectoryEntry(f)) continue;
    const parts = f.replace(/\\/g, '/').split('/');
    if (parts[0].toLowerCase() !== wrapper) continue;
    if (parts.length === 2 && MOD_ROOT_EXTENSIONS.includes(path.extname(parts[1]).toLowerCase())) {
      return wrapper;
    }
    if (parts.length > 2 && STANDARD_DATA_DIRS.includes(parts[1].toLowerCase())) {
      return wrapper;
    }
  }

  return undefined;
}

// Strips a leading "<wrapper>/" or "<wrapper>\" segment, if present.
function stripWrapperFolder(file, wrapper) {
  if (!wrapper) return file;
  const normalized = file.replace(/\\/g, '/');
  if (!normalized.toLowerCase().startsWith(wrapper + '/')) return file;
  return normalized.slice(wrapper.length + 1);
}

function testForArchives(files, gameId) {
  const supported = (gameId === GAME_ID);

  return Promise.resolve({
    supported,
    requiredFiles: []
  });
}

/**
 * Describes the archive being installed.
 *
 * The installer is handed the archive's path and the id of its download, but not
 * the file id Vortex matched it against; the download record keeps that metadata,
 * and a local "Install From File" has no download at all.
 */
function incomingArchive(details, archivePath, state) {
  const archiveId = details ? details.archiveId : undefined;
  const download = archiveId === undefined || state === undefined
    ? undefined
    : util.getSafe(state, ['persistent', 'downloads', 'files', archiveId], undefined);

  return {
    fileId: download === undefined
      ? undefined
      : util.getSafe(download, ['modInfo', 'fileId'], undefined),
    fileMD5: download === undefined
      ? undefined
      : util.getSafe(download, ['fileMD5'], undefined),
  };
}

/**
 * Decides whether this install is an update of a mod, a reinstall of the same
 * file, or a fresh install.
 *
 * Vortex tells the installer that it is replacing something (`previousAttributes`)
 * but not whether that something is another version: an update and a reinstall
 * take the same path. The download's file id and MD5 are what differ, so the same
 * file id or the same archive hash means the user reinstalled, and anything else
 * means an update. A local archive has neither, and counts as an update, which is
 * the safe side of a wrong guess: the user's .ini is kept either way.
 */
function classifyInstall(previousAttributes, incoming) {
  if (!previousAttributes || typeof previousAttributes !== 'object') return 'fresh';

  const sameFileId = previousAttributes.fileId !== undefined
    && incoming.fileId !== undefined
    && String(previousAttributes.fileId) === String(incoming.fileId);
  const sameArchive = typeof previousAttributes.fileMD5 === 'string'
    && typeof incoming.fileMD5 === 'string'
    && previousAttributes.fileMD5.toLowerCase() === incoming.fileMD5.toLowerCase();

  return (sameFileId || sameArchive) ? 'reinstall' : 'update';
}

/** Name of the mod being replaced, for the dialog. */
function replacedModName(details) {
  const attributes = details ? details.previousAttributes : undefined;
  const name = attributes && (attributes.name || attributes.modName);
  return (typeof name === 'string' && name.trim().length > 0) ? name.trim() : 'This mod';
}

/**
 * Whether a dialog's checkbox came back ticked. Vortex hands checkbox state back
 * on `input` keyed by the checkbox id (that is how its own dialogs read them);
 * `checkboxIds` is accepted as well so a change of shape only costs the default.
 */
function isCheckboxChecked(result, id) {
  const input = result ? result.input : undefined;
  if (input && typeof input === 'object' && typeof input[id] === 'boolean') return input[id];
  return Array.isArray(result && result.checkboxIds) && result.checkboxIds.includes(id);
}

/**
 * Asks, on a reinstall only, whether the mod's own .ini files should replace the
 * ones in the game folder.
 *
 * A reinstall is the one install where the user expects the mod's files back, so
 * "Overwrite .ini's" is ticked by default; unticking it keeps the edited copies
 * for this install only. Nothing is remembered, unlike the setting that governs
 * updates. Unattended installs (a collection, a queued install) and a Vortex with
 * no dialog API overwrite, which is what the default answer would have done.
 */
async function overwriteIniOnReinstall(api, details, unattended) {
  if (unattended || !api || typeof api.showDialog !== 'function') return true;

  const result = await api.showDialog('question', 'Reinstall .ini files', {
    text: `${replacedModName(details)} ships .ini files. Overwrite the copies in the game `
      + 'folder, or keep the ones you edited for this install?',
    checkboxes: [
      { id: OVERWRITE_INI_CHECKBOX, text: 'Overwrite .ini\'s', value: true },
    ],
  }, [{ label: 'Continue' }]);

  return isCheckboxChecked(result, OVERWRITE_INI_CHECKBOX);
}

/**
 * Decides whether the .ini files already in the game folder replace the ones in
 * the archive being installed.
 *
 * An update follows the setting; a reinstall asks, and only when there is
 * something to keep; anything else deploys the archive's files.
 */
async function shouldKeepIniFiles({ kind, state, details, api, unattended, hasExisting }) {
  if (kind === 'update') {
    return util.getSafe(state, ['settings', GAME_ID, SETTING_KEEP_INI_ON_UPDATE], true);
  }
  if (kind !== 'reinstall' || !hasExisting) return false;

  return !(await overwriteIniOnReinstall(api, details, unattended));
}

// Overwrites the extracted copy of one file. The install itself must not fail
// because a .ini could not be carried over, so the error is only logged.
async function replaceExtractedFile(sourcePath, content, destination) {
  try {
    await fs.writeFileAsync(sourcePath, content);
  } catch (err) {
    log('warn', 'Could not keep the existing .ini file of an updated mod',
      { destination, error: err.message });
  }
}

/**
 * Keeps the .ini files a mod installs from overwriting the copies the user
 * already has, when the update setting or the reinstall dialog says so.
 *
 * Returning the archive's file untouched would deploy the mod's version, so the
 * user's file is written over the extracted one and Vortex deploys that.
 * Resolves to the destinations that were kept, for the log.
 */
async function keepEditedIniFiles(copies, options) {
  const { state, extractPath, details, archivePath, api, unattended } = options;
  const iniCopies = copies.filter((copy) => isIniFile(copy.destination));
  if (iniCopies.length === 0 || state === undefined) return [];

  const kind = classifyInstall(details ? details.previousAttributes : undefined,
    incomingArchive(details, archivePath, state));
  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  const canRead = (gamePath !== undefined) && (extractPath !== undefined);

  // Read what the user already has before deciding anything: a reinstall with
  // nothing to keep has nothing to ask about.
  const existing = [];
  if (canRead) {
    for (const copy of iniCopies) {
      const content = await readIniToKeep(copy.destination, gamePath);
      if (content !== undefined) existing.push({ copy, content });
    }
  }

  const keepExisting = await shouldKeepIniFiles({
    kind, state, details, api, unattended, hasExisting: existing.length > 0,
  });

  const preserved = [];
  if (keepExisting) {
    for (const { copy, content } of existing) {
      await replaceExtractedFile(path.join(extractPath, copy.source), content, copy.destination);
      preserved.push(copy.destination);
    }
  }

  // The copies are used up by this install, but they are only dropped once Vortex
  // reports success: a failed install leaves them as the last copy of the edits.
  for (const copy of iniCopies) {
    rememberIniForget(copy.destination);
  }

  if (preserved.length > 0) {
    log('info', 'Kept the existing .ini files of an installed mod', preserved);
  }
  return preserved;
}

/**
 * Builds the install instructions for a Fallout 76 mod.
 *
 * Every .ba2 in the archive is recorded on the mod as `ba2archives`; that
 * attribute is the only record of what a mod contributes to
 * sResourceArchive2List, and `disable`/`uninstall` rely on it. Every .ini file is
 * recorded as `iniFiles` for the same reason: it is what tells a later update
 * which files of the replaced mod are worth keeping (see lib/ini-rescue.js).
 *
 * `api` is the extension API, needed to read the setting, to identify the archive
 * and to ask about a reinstall; the other parameters are exactly Vortex's
 * installer callback.
 */
async function installAndRegisterArchives(files, extractPath, gameId, progressDelegate,
  choices, unattended, archivePath, details, api) {
  const ba2Files = [...new Set(
    files
      .filter((f) => !isDirectoryEntry(f))
      .filter((f) => path.extname(f).toLowerCase() === ARCHIVE_EXT)
      .map((f) => path.basename(f))
  )];

  // Handle archives whose content lives inside a single wrapper folder with no
  // Data/ folder in it (e.g. "SmootherFishing/SmootherFishing.ba2"): treat that
  // folder as the mod root so its contents land directly in the game's Data/.
  const wrapper = detectWrapperFolder(files);

  const copies = files.reduce((accum, f) => {
    if (isDirectoryEntry(f)) return accum;

    const destination = sanitizeDestination(stripWrapperFolder(f, wrapper));

    // A destination of '' or 'data' means the entry was only a folder prefix.
    if (!destination || destination.toLowerCase() === 'data') return accum;

    accum.push({ type: 'copy', source: f, destination });
    return accum;
  }, []);

  const iniFiles = copies.filter((copy) => isIniFile(copy.destination))
    .map((copy) => copy.destination);

  const attributes = [];
  if (ba2Files.length) attributes.push({ type: 'attribute', key: 'ba2archives', value: ba2Files });
  if (iniFiles.length) attributes.push({ type: 'attribute', key: 'iniFiles', value: iniFiles });

  await keepEditedIniFiles(copies, {
    state: api && api.store ? api.store.getState() : undefined,
    extractPath,
    details,
    archivePath,
    api,
    unattended,
  });

  return { instructions: attributes.concat(copies) };
}

module.exports = {
  sanitizeDestination,
  detectWrapperFolder,
  stripWrapperFolder,
  classifyInstall,
  testForArchives,
  installAndRegisterArchives,
};
