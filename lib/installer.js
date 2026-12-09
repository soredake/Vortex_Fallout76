'use strict';

const path = require('path');
const { fs, log, util } = require('vortex-api');

const {
  ARCHIVE_EXT,
  GAME_ID,
  MOD_TYPE_ROOT,
  SETTING_KEEP_INI_ON_UPDATE,
  STANDARD_DATA_DIRS,
} = require('./game');
const { inspectArchives, listEntries } = require('./ba2');
const { normalizeHudName, widgetNameFromPath, widgetNamesFromArchive } =
  require('./hudmodloader');
const { isHudModLoaderWidget } = require('./swf');
const { collectUnimapBooks } = require('./unimap');
const { conflictMessage, dllOwners, findDllConflicts, rootDllsOf } =
  require('./root-mod');
const {
  findDeployedFileConflicts,
  findArchiveFileConflicts,
  findArchiveOverlaps,
  conflictMessage: plainConflictMessage,
  archiveConflictMessage,
} = require('./mod-conflicts');
const {
  isKeptFile,
  isRootModType,
  readIniToKeep,
  rememberUsedIniFiles,
} = require('./ini-rescue');

// File extensions that mean "this folder holds a mod root", used only to decide
// whether a single top-level folder is a packaging wrapper. `.ini` is deliberately
// absent: a config file alone is not evidence of a mod root, and treating it as one
// flattened `ModName/config.ini` into Data/ and lost the folder the mod expected.
// `.dll` is here because a DLL next to the game executable is packaged the same way
// (`XSCAL/dxgi.dll`), and dropping the wrapper is what puts it at the game root.
const MOD_ROOT_EXTENSIONS = ['.ba2', '.esm', '.esp', '.cdx', '.dll'];

// Id of the checkbox in the reinstall dialog.
const OVERWRITE_INI_CHECKBOX = 'overwriteIniFiles';

function isDirectoryEntry(file) {
  return file.endsWith('/') || file.endsWith('\\');
}

/**
 * Whether an archive entry is documentation (`readme*` or `install*`, any case,
 * any folder).
 *
 * Documentation is not game content: deploying it only leaves files in `Data/` (or
 * next to the executable for a root mod) that the game never reads, so it is left
 * out of the install instructions.
 */
function isDocumentationFile(file) {
  const name = file.replace(/\\/g, '/').split('/').pop();
  return /^(readme|install)/i.test(name);
}

/**
 * Normalizes a destination path inside the game's Data/ folder.
 *
 * - Leading slashes are dropped: archives must land inside Data/, never above it.
 * - Leading "Data/" folders are stripped (repeatedly, for Data/Data/) so files
 *   don't end up in Data/Data/.
 * - "<wrapper>/Data/..." loses both levels, unless the top folder is a standard
 *   Data subfolder name (then it is real game content, not a wrapper).
 * - A path with a `..` segment is dropped (returns ''), because it resolves outside
 *   the folder the file would be deployed to. The archive is untrusted input, and a
 *   destination is used for reads and writes in the game folder.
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

  if (clean.split(/[\\/]+/).includes('..')) {
    log('warn', 'Ignored an archive entry that points outside the game folder', file);
    return '';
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
 * like a mod root: a content file (.ba2/.esm/.esp/.cdx/.dll) directly inside it, or a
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

/** First of the given values that is actually there. */
function firstDefined(values) {
  return values.find((value) => value !== undefined && value !== null);
}

/**
 * Describes the archive being installed, from the record of its download.
 *
 * A Nexus download keeps its ids under `modInfo.nexus.ids` (`queryDLInfo` writes
 * them there); older records and third-party meta servers used `modInfo.ids`, and
 * some carry a plain `modInfo.fileId`, so all three are read. `fileMD5` is set on
 * the record when the download is finalized, and `localPath` is always there.
 *
 * The installer is handed the archive's path instead, so that is the fallback for
 * an install that has no download record at all ("Install From File").
 */
function incomingArchive(details, archivePath, state) {
  const archiveId = details ? details.archiveId : undefined;
  const download = archiveId === undefined || state === undefined
    ? undefined
    : util.getSafe(state, ['persistent', 'downloads', 'files', archiveId], undefined);
  const modInfo = download === undefined
    ? undefined
    : util.getSafe(download, ['modInfo'], undefined);

  return {
    fileId: firstDefined([
      util.getSafe(modInfo, ['fileId'], undefined),
      util.getSafe(modInfo, ['nexus', 'ids', 'fileId'], undefined),
      util.getSafe(modInfo, ['ids', 'fileId'], undefined),
      util.getSafe(modInfo, ['revisionId'], undefined),
    ]),
    fileMD5: util.getSafe(download, ['fileMD5'], undefined),
    fileName: firstDefined([
      util.getSafe(download, ['localPath'], undefined),
      archivePath ? path.basename(archivePath) : undefined,
    ]),
  };
}

function sameValue(left, right) {
  return left !== undefined && right !== undefined
    && String(left).toLowerCase() === String(right).toLowerCase();
}

/**
 * The file name of a download path.
 *
 * Vortex records the download's `localPath`, the full path of the archive on disk,
 * and keeps it as the mod's `fileName` attribute. Comparing the two raw values made
 * the name rule miss whenever the archive moved or the same file was downloaded
 * again elsewhere, so this rule compares file names on both sides.
 */
function archiveFileName(value) {
  if (value === undefined || value === null) return undefined;
  const name = path.basename(String(value).replace(/\\/g, '/'));
  return name.length > 0 ? name : undefined;
}

/**
 * Decides whether this install is an update of a mod, a reinstall of the same
 * file, or a fresh install, and says which rule decided it.
 *
 * Vortex tells the installer that it is replacing something (`previousAttributes`)
 * but not whether that something is another version: an update and a reinstall
 * take the same path. Identity is the only difference, so the rules run from the
 * strongest to the weakest signal:
 *
 *   1. the same Nexus file id — the same file, downloaded again;
 *   2. the same archive MD5 — the same bytes, whatever the id says;
 *   3. the same archive file name — the same download, without either id
 *      (compared by file name: both sides can be absolute paths).
 *
 * A replacement that matches none of them is another version, and counts as an
 * update: keeping the user's .ini is the safe side of a wrong guess. That is also
 * what an archive with no identities at all gets (a local file installed by hand,
 * or a mod installed by an older Vortex that recorded no download).
 */
function classifyInstall(previousAttributes, incoming) {
  if (!previousAttributes || typeof previousAttributes !== 'object') {
    return { kind: 'fresh', rule: 'noPreviousMod' };
  }

  if (sameValue(previousAttributes.fileId, incoming.fileId)) {
    return { kind: 'reinstall', rule: 'sameFileId' };
  }
  if (sameValue(previousAttributes.fileMD5, incoming.fileMD5)) {
    return { kind: 'reinstall', rule: 'sameArchiveHash' };
  }
  if (sameValue(archiveFileName(previousAttributes.fileName),
    archiveFileName(incoming.fileName))) {
    return { kind: 'reinstall', rule: 'sameArchiveName' };
  }

  return { kind: 'update', rule: 'unidentifiedArchive' };
}

/**
 * The mod type of the version being replaced, when that mod is still in the profile.
 *
 * Nothing ever clears a mod's type: the installer only sets one on install. An
 * archive that stops shipping a DLL therefore keeps deploying into the game folder,
 * and its config files have to be looked for there.
 */
function replacedModType(state, details) {
  const replaced = details && details.previousStagingFolder
    ? path.basename(details.previousStagingFolder).toLowerCase()
    : undefined;
  if (replaced === undefined) return undefined;

  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  for (const mod of Object.values(mods)) {
    if (mod && String(mod.installationPath || '').toLowerCase() === replaced) return mod.type;
  }

  return undefined;
}

// One notification per install for every .ba2 the game cannot load. The id is
// stable so Vortex replaces the one on screen instead of stacking a notification per
// archive, and a collection install that trips several of them still shows one.
const UNREADABLE_ARCHIVE_NOTIFICATION = 'fallout76-ba2-unreadable';
const BROKEN_ARCHIVE_NOTIFICATION = 'fallout76-ba2-broken';
const DLL_CONFLICT_NOTIFICATION = 'fallout76-dll-conflict';

/**
 * The name to call this mod in a notification.
 *
 * A new install has no mod record yet, so the name comes from the version being
 * replaced, then the download record (where Vortex keeps the Nexus mod name), then
 * the archive's own file name.
 */
function installedModName(state, details, archivePath) {
  const previous = details ? details.previousAttributes : undefined;
  const previousName = previous && (previous.name || previous.modName);
  if (typeof previousName === 'string' && previousName.trim().length > 0) {
    return previousName.trim();
  }

  const archiveId = details ? details.archiveId : undefined;
  const downloadName = (archiveId === undefined || state === undefined)
    ? undefined
    : util.getSafe(state,
      ['persistent', 'downloads', 'files', archiveId, 'modInfo', 'name'], undefined);
  if (typeof downloadName === 'string' && downloadName.trim().length > 0) {
    return downloadName.trim();
  }

  if (typeof archivePath === 'string' && archivePath.length > 0) return path.basename(archivePath);
  return 'This mod';
}

/**
 * Tells the user that archives of this mod could not be checked.
 *
 * These are the failures the reader calls a limitation of its own — another BA2
 * version, PlayStation textures, an unusual chunk layout — so the archive may load
 * fine in game and the install goes ahead. Saying so is still worth it: the log line
 * looks exactly like nothing being wrong, and if the mod does nothing in game this is
 * the first place to look.
 */
function notifyUnreadableArchives(api, state, details, archivePath, unreadable) {
  if (!api || typeof api.sendNotification !== 'function' || unreadable.length === 0) return;

  const files = unreadable.map((result) => result.name);
  const listed = files.length > 3
    ? `${files.slice(0, 3).join(', ')} and ${files.length - 3} more`
    : files.join(', ');

  api.sendNotification({
    id: UNREADABLE_ARCHIVE_NOTIFICATION,
    type: 'warning',
    title: 'A .ba2 in this mod could not be checked',
    message: `${installedModName(state, details, archivePath)}: ${listed}. This archive is `
      + 'in a layout the extension\'s BA2 reader does not implement, so it was not '
      + 'checked; the game may still load it, but if the mod does nothing in game, that '
      + 'archive is the place to look.',
  });
}

/**
 * Refuses an install whose .ba2 files are damaged.
 *
 * A damaged archive is not a reader limitation: the game loads nothing from it, so the
 * mod would install, be listed in sResourceArchive2List and do nothing — the failure
 * this extension exists to catch. The message names the files, and nothing has been
 * deployed when this throws.
 */
async function refuseBrokenArchives(api, state, details, archivePath, broken) {
  const files = broken.map((result) => result.name);
  const listed = files.length > 3
    ? `${files.slice(0, 3).join(', ')} and ${files.length - 3} more`
    : files.join(', ');

  log('warn', 'Refused a mod whose .ba2 archives are damaged', { archives: files });

  if (api && typeof api.sendNotification === 'function') {
    api.sendNotification({
      id: BROKEN_ARCHIVE_NOTIFICATION,
      type: 'error',
      title: 'Mod not installed: damaged .ba2',
      message: `${installedModName(state, details, archivePath)}: ${listed}. The game loads `
        + 'nothing from a damaged archive, so this mod was not installed. Re-download it; '
        + 'if the archive is still damaged, the download itself is broken.',
    });
  }

  throw new util.UserCanceled();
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
 * Asks, on a reinstall only, whether the mod's own config files should replace
 * the ones in the game folder.
 *
 * A reinstall is the one install where the user expects the mod's files back, so
 * "Overwrite config files" is ticked by default; unticking it keeps the edited copies
 * for this install only. Nothing is remembered, unlike the setting that governs
 * updates. Unattended installs (a collection, a queued install) and a Vortex with
 * no dialog API overwrite, which is what the default answer would have done.
 */
async function overwriteIniOnReinstall(api, details, unattended) {
  if (unattended || !api || typeof api.showDialog !== 'function') return true;

  const result = await api.showDialog('question', 'Reinstall config files', {
    text: `${replacedModName(details)} ships .ini files or UniMapConfig.xml. Overwrite `
      + 'the copies in the game folder, or keep the ones you edited for this install?',
    checkboxes: [
      { id: OVERWRITE_INI_CHECKBOX, text: 'Overwrite config files', value: true },
    ],
  }, [{ label: 'Continue' }]);

  return isCheckboxChecked(result, OVERWRITE_INI_CHECKBOX);
}

/**
 * Decides whether the kept config files already in the game folder replace the ones
 * in the archive being installed.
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

// Overwrites the extracted copy of one file and reports whether it worked. The
// install itself must not fail because a config file could not be carried over, and a
// failure must leave the kept copy in place, so the error is only logged.
async function replaceExtractedFile(sourcePath, content, destination) {
  try {
    await fs.writeFileAsync(sourcePath, content);
    return true;
  } catch (err) {
    log('warn', 'Could not keep the existing config file of an updated mod',
      { destination, error: err.message });
    return false;
  }
}

/**
 * Keeps the config files a mod installs from overwriting the copies the user
 * already has, when the update setting or the reinstall dialog says so.
 *
 * Returning the archive's file untouched would deploy the mod's version, so the
 * user's file is written over the extracted one and Vortex deploys that. The files
 * covered are .ini files and UniMapConfig.xml (see `isKeptFile`).
 *
 * `isRoot` is where this mod deploys (see `replacedModType`): a DLL mod's config
 * files sit in the game folder, not in `Data/`.
 */
async function keepEditedIniFiles(copies, options) {
  const { state, extractPath, details, archivePath, api, unattended, isRoot } = options;
  const keptCopies = copies.filter((copy) => isKeptFile(copy.destination));
  if (keptCopies.length === 0 || state === undefined) return;

  const incoming = incomingArchive(details, archivePath, state);
  const { kind, rule } = classifyInstall(details ? details.previousAttributes : undefined,
    incoming);
  // Which rule decided matters when a user reports that an update kept their config
  // when it should not have (or the other way round).
  log('debug', 'Install kind for a mod with config files', { kind, rule });

  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  const canRead = typeof gamePath === 'string' && gamePath.length > 0
    && typeof extractPath === 'string' && extractPath.length > 0;

  // Read what the user already has before deciding anything: a reinstall with
  // nothing to keep has nothing to ask about.
  const existing = [];
  if (canRead) {
    for (const copy of keptCopies) {
      const content = await readIniToKeep(copy.destination, gamePath, isRoot);
      if (content !== undefined) existing.push({ copy, content });
    }
  }

  const keepExisting = await shouldKeepIniFiles({
    kind, state, details, api, unattended, hasExisting: existing.length > 0,
  });

  // Destinations this install has taken over, so their kept copies can go once it
  // succeeds. A copy whose content could not be written into the install is left
  // out: it is then the only remaining version of the user's edits.
  const used = [];
  for (const { copy, content } of existing) {
    const kept = keepExisting
      && await replaceExtractedFile(path.join(extractPath, copy.source), content,
        copy.destination);

    if (kept || !keepExisting) used.push(copy.destination);
  }

  rememberUsedIniFiles(details ? details.archiveId : undefined, used, isRoot);
}

/**
 * Refuses an install that would put a DLL where another mod already has one.
 *
 * The game loads a single `dxgi.dll` from its own folder, so letting a second mod
 * replace it would break the first mod without saying so. The user is told which mod
 * owns the file and that it has to be disabled _and_ deployed, and the install is
 * abandoned; nothing of the new mod has been deployed at this point.
 */
async function refuseDllConflict(state, details, dlls, api) {
  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  // The replaced version is removed before the install, so it is not in the way.
  const replaced = details && details.previousStagingFolder
    ? path.basename(details.previousStagingFolder)
    : undefined;

  const conflicts = await findDllConflicts(gamePath, dlls, dllOwners(state, GAME_ID, replaced));
  if (conflicts.length === 0) return;

  log('warn', 'Refused a mod that would overwrite a DLL another mod installed',
    { gamePath, dlls: conflicts.map((conflict) => conflict.dll) });

  if (api && typeof api.sendNotification === 'function') {
    api.sendNotification({
      id: DLL_CONFLICT_NOTIFICATION,
      type: 'error',
      title: 'Mod not installed',
      message: conflictMessage(conflicts),
    });
  }

  throw new util.UserCanceled();
}

/** The members of the .ba2 archives this install provides. */
function archiveEntries(copies, extractPath) {
  const archives = [];
  if (typeof extractPath !== 'string') return archives;

  for (const copy of copies) {
    if (path.extname(copy.destination).toLowerCase() !== ARCHIVE_EXT) continue;

    const listed = listEntries(path.join(extractPath, copy.source));
    // A damaged archive already refuses the install elsewhere; here it simply has no
    // members to compare.
    if (!listed.ok) continue;
    archives.push({ archive: copy.destination, entries: listed.entries });
  }

  return archives;
}

/** The members of the .ba2 archives other mods already deploy. */
function deployedArchiveEntries(manifest, gamePath, replaced) {
  const archives = [];
  if (typeof gamePath !== 'string' || gamePath.length === 0) return archives;

  const files = manifest && Array.isArray(manifest.files) ? manifest.files : [];
  const seen = new Set();

  for (const file of files) {
    if (!file || typeof file.relPath !== 'string' || typeof file.source !== 'string') continue;
    if (path.extname(file.relPath).toLowerCase() !== ARCHIVE_EXT) continue;
    if (replaced !== undefined
      && file.source.toLowerCase() === String(replaced).toLowerCase()) {
      continue;
    }

    const key = file.relPath.replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    // The default mod type deploys into Data/, and the manifest path is relative to it.
    const listed = listEntries(path.join(gamePath, 'Data', ...file.relPath.split(/[\\/]+/)));
    if (!listed.ok) continue;
    archives.push({
      archive: path.basename(file.relPath),
      source: file.source,
      entries: listed.entries,
    });
  }

  return archives;
}

/**
 * Refuses an install whose plain-mod files another mod already deploys.
 *
 * Deploying the new mod would replace those files, and only one version of a path can
 * exist in `Data/`, so the first mod silently stops doing what it did. The deployment
 * manifest names the mod that owns each file. The user is told which files and mods
 * are in the way, and that the other mod has to be disabled _and_ deployed before this
 * one can be installed; nothing of this mod has been deployed when this throws.
 *
 * A manifest that cannot be read is logged and skipped: it must not fail an otherwise
 * valid install, and a source with no matching mod record is reported without a name.
 *
 * `.swf` files packed inside a `.ba2` are not manifest entries, so they are compared
 * separately: an archive member collides with the same path loose or inside another
 * archive, and the game would silently load only one of them.
 */
async function refuseFileConflicts(copies, state, details, api, archivePath, extractPath) {
  if (!api || typeof util.getManifest !== 'function') return;

  let manifest;
  try {
    manifest = await util.getManifest(api, '', GAME_ID);
  } catch (err) {
    log('warn', 'Could not read the deployment manifest to check mod file conflicts',
      { error: err.message });
    return;
  }

  const replaced = details && details.previousStagingFolder
    ? path.basename(details.previousStagingFolder)
    : undefined;
  const conflicts = findDeployedFileConflicts(copies, manifest, {
    state,
    gameId: GAME_ID,
    replacedInstallationPath: replaced,
  });
  if (conflicts.length > 0) {
    log('warn', 'Refused a mod that would overwrite files another mod deployed',
      {
        files: conflicts.map((conflict) =>
          `${conflict.file} (${conflict.name || 'an unrecorded mod'})`),
      });

    if (typeof api.sendNotification === 'function') {
      api.sendNotification({
        id: FILE_CONFLICT_NOTIFICATION,
        type: 'error',
        title: 'Mod not installed',
        message: `${installedModName(state, details, archivePath)}: `
          + plainConflictMessage(conflicts),
      });
    }

    throw new util.UserCanceled();
  }

  const archivedFiles = archiveEntries(copies, extractPath);
  const providesSwf = copies.some((copy) =>
    path.extname(copy.destination).toLowerCase() === '.swf')
    || archivedFiles.some((archive) => archive.entries.some((entry) =>
      path.extname(entry).toLowerCase() === '.swf'));
  // Nothing to compare with another mod's archives unless this mod ships one, or an
  // SWF that can collide with a member of one.
  if (archivedFiles.length === 0 && !providesSwf) return;

  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  const deployedArchives = deployedArchiveEntries(manifest, gamePath, replaced);

  if (providesSwf) {
    const swfConflicts = findArchiveFileConflicts(copies, manifest, archivedFiles,
      deployedArchives,
      { state, gameId: GAME_ID, replacedInstallationPath: replaced });
    if (swfConflicts.length > 0) {
      log('warn', 'Refused a mod whose .swf collides with a file another mod provides',
        {
          files: swfConflicts.map((conflict) =>
            `${conflict.file} (${conflict.name || 'an unrecorded mod'})`),
        });

      if (typeof api.sendNotification === 'function') {
        api.sendNotification({
          id: SWF_CONFLICT_NOTIFICATION,
          type: 'error',
          title: 'Mod not installed',
          message: `${installedModName(state, details, archivePath)}: `
            + archiveConflictMessage(swfConflicts),
        });
      }

      throw new util.UserCanceled();
    }
  }

  // A member two archives share is normal: the later archive in sResourceArchive2List
  // wins. The log names the overlap so a mod that appears to do nothing can be
  // traced, and nothing is refused.
  const overlaps = findArchiveOverlaps(archivedFiles, deployedArchives);
  if (overlaps.length > 0) {
    log('debug', 'Archives of this mod share files with archives another mod deploys; '
      + 'the later archive in sResourceArchive2List wins',
    {
      count: overlaps.length,
      overlaps: overlaps.slice(0, 10).map((overlap) =>
        `${overlap.file} (this mod: ${overlap.archive}, other: ${overlap.otherArchive})`),
    });
  }
}

/**
 * The names a mod's .ba2 files are listed under in sResourceArchive2List.
 *
 * The game resolves an entry as a file in `Data/` and loads nothing else, so the name
 * is the file name of an archive that sits directly there (`moveArchivesToDataRoot`
 * puts it there when the mod had it in a subfolder). Duplicates are dropped because two
 * entries for one file would make the game load it twice.
 */
function archiveListNames(copies) {
  const names = [];
  const seen = new Set();

  for (const copy of copies) {
    if (path.extname(copy.destination).toLowerCase() !== ARCHIVE_EXT) continue;

    const name = copy.destination.replace(/[\\/]+/g, '\\').replace(/^\\+/, '');
    const key = name.toLowerCase();
    if (seen.has(key)) continue;

    seen.add(key);
    names.push(name);
  }

  return names;
}

// One notification per install for each kind of archive surprise. The ids are stable so
// a mod shipping several archives still shows one notification per kind.
const MOVED_ARCHIVE_NOTIFICATION = 'fallout76-ba2-moved';
const ROOT_ARCHIVE_NOTIFICATION = 'fallout76-ba2-game-folder';
const DUPLICATE_ARCHIVE_NOTIFICATION = 'fallout76-ba2-duplicate';
const FILE_CONFLICT_NOTIFICATION = 'fallout76-mod-file-conflicts';
const SWF_CONFLICT_NOTIFICATION = 'fallout76-swf-conflicts';

/**
 * Moves archives that would land in a Data subfolder into Data/ itself.
 *
 * Fallout 76 loads only the archives that are directly in `Data/`; an entry in
 * sResourceArchive2List names the file, and one that points into a subfolder is never
 * loaded, whatever the list says. Such an archive is therefore installed as
 * `Data/<name>.ba2` instead of under the folder the mod put it in, which is the only
 * place the game will find it. Nothing else moves: loose files are found wherever the
 * mod keeps them.
 *
 * Relocating can make two archives share one destination (`A/Mod.ba2` and `B/Mod.ba2`,
 * or `Mod.ba2` and `Sub/Mod.ba2`); those are returned as `duplicates` with every
 * source named, because only one file can be `Data/Mod.ba2` and silently dropping one
 * would hide the problem. Archives already at the root are checked too, so a case-only
 * clash (`mod.ba2` and `Mod.ba2`) is reported rather than deployed over.
 */
function moveArchivesToDataRoot(copies) {
  const moved = [];

  for (const copy of copies) {
    if (path.extname(copy.destination).toLowerCase() !== ARCHIVE_EXT) continue;
    if (!/[\\/]/.test(copy.destination)) continue;

    const from = copy.destination;
    copy.destination = path.basename(from.replace(/\\/g, '/'));
    moved.push({ from, to: copy.destination });
  }

  // Every copy is checked, moved or not. A mod can ship `Mod.ba2` at the root and
  // another `Mod.ba2` in a subfolder, and the subfolder one is moved onto the first:
  // the notification has to name every source, or the user cannot tell what to fix.
  const byDestination = new Map();
  const duplicates = [];
  for (const copy of copies) {
    if (path.extname(copy.destination).toLowerCase() !== ARCHIVE_EXT) continue;

    const key = copy.destination.toLowerCase();
    const existing = byDestination.get(key);
    if (existing === undefined) {
      byDestination.set(key, copy);
      continue;
    }

    const duplicate = duplicates.find((entry) => entry.destination.toLowerCase() === key);
    if (duplicate === undefined) {
      duplicates.push({ destination: copy.destination, sources: [existing.source, copy.source] });
    } else {
      duplicate.sources.push(copy.source);
    }
  }

  return { moved, duplicates };
}

/**
 * Warns that a DLL mod also ships archives.
 *
 * Its mod type deploys the whole mod next to the executable, where Fallout 76 loads no
 * archives at all, so those files are left out of `ba2archives`: an entry in
 * sResourceArchive2List would point at a file the game never opens.
 */
function notifyArchivesInGameFolder(api, state, details, archivePath, names) {
  if (!api || typeof api.sendNotification !== 'function' || names.length === 0) return;

  const listed = names.length > 3
    ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
    : names.join(', ');

  api.sendNotification({
    id: ROOT_ARCHIVE_NOTIFICATION,
    type: 'warning',
    title: 'A .ba2 in this DLL mod cannot load',
    message: `${installedModName(state, details, archivePath)}: ${listed}. This mod is `
      + 'installed into the game folder, and Fallout 76 loads archives only from Data/, '
      + 'so the archive is not added to sResourceArchive2List. Ask the mod author for a '
      + 'version that keeps the archive in Data/.',
  });
}

/** Tells the user that some of this mod's archives were installed in Data/ itself. */
function notifyMovedArchives(api, state, details, archivePath, moved) {
  if (!api || typeof api.sendNotification !== 'function' || moved.length === 0) return;

  const listed = moved
    .slice(0, 3)
    .map(({ from, to }) => `${from} as ${to}`)
    .join(', ') + (moved.length > 3 ? ` and ${moved.length - 3} more` : '');

  api.sendNotification({
    id: MOVED_ARCHIVE_NOTIFICATION,
    type: 'info',
    title: 'A .ba2 of this mod was installed in Data',
    message: `${installedModName(state, details, archivePath)}: ${listed}. Fallout 76 only `
      + 'loads archives that are directly in Data/, never from a subfolder, so the file '
      + 'was installed there instead. Its entry in sResourceArchive2List names it by file '
      + 'name.',
  });
}

/**
 * Refuses an install whose archives would end up under one file name.
 *
 * Only one `Data/<name>.ba2` can exist, and the game loads archives by that name, so
 * two archives of one install that share it cannot both work. Naming both is the only
 * thing the user can act on: the mod has to be repackaged.
 */
async function refuseDuplicateArchives(api, state, details, archivePath, duplicates) {
  const listed = duplicates
    .map(({ destination, sources }) => `${destination} from ${sources.join(' and ')}`)
    .join('; ');

  log('warn', 'Refused a mod with archives that share one file name', { duplicates });

  if (api && typeof api.sendNotification === 'function') {
    api.sendNotification({
      id: DUPLICATE_ARCHIVE_NOTIFICATION,
      type: 'error',
      title: 'Mod not installed: two archives, one name',
      message: `${installedModName(state, details, archivePath)}: ${listed}. Fallout 76 `
        + 'loads archives only from the Data folder itself, so both cannot be installed '
        + 'under that name. Ask the mod author for a repackaged archive.',
    });
  }

  throw new util.UserCanceled();
}

/**
 * Widget names (hudmodloader.ini lines) one install provides.
 *
 * HUDModLoader loads a widget only when its name is a line in Data/hudmodloader.ini,
 * and a mod installed through Vortex never adds itself there. A widget is an SWF
 * directly inside interface/ that embeds the HUDTools classes, shipped loose in the
 * mod archive or inside one of its .ba2 archives, and the line is its file name
 * without the .swf extension. Both forms are read while the files are still in the
 * extracted folder (lib/hudmodloader.js).
 *
 * Duplicates are dropped: a widget may be both loose and inside an archive, two
 * archives may ship the same widget, and a HUDModLoader line must not appear twice.
 */
async function collectHudWidgets(copies, extractPath) {
  const widgets = [];
  const seen = new Set();

  const add = (names) => {
    for (const name of names) {
      const key = normalizeHudName(name);
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      widgets.push(name);
    }
  };

  // A HUD mod can ship its SWF loose in the archive instead of packing it into a
  // .ba2; the copy destinations are relative to Data/, like the archive entries.
  // The ActionScript is what tells a widget from the game's own interface SWF:
  // the HUDTools classes, or an explicit HUDMenu-host requirement.
  for (const copy of copies) {
    const name = widgetNameFromPath(copy.destination);
    if (name === undefined) continue;

    let data;
    try {
      data = await fs.readFileAsync(path.join(extractPath, copy.source));
    } catch (err) {
      log('warn', 'Could not read a loose HUD widget of a mod being installed',
        { file: copy.source, error: err && err.message ? err.message : String(err) });
      continue;
    }

    if (isHudModLoaderWidget(data)) add([name]);
  }

  for (const copy of copies) {
    if (path.extname(copy.destination).toLowerCase() !== ARCHIVE_EXT) continue;
    add(widgetNamesFromArchive(path.join(extractPath, copy.source)));
  }

  return widgets;
}

/**
 * Builds the install instructions for a Fallout 76 mod.
 *
 * Every .ba2 in the archive is recorded on the mod as `ba2archives`, as the path it
 * deploys to inside Data/ (see `archiveListNames`); that attribute is the only record
 * of what a mod contributes to sResourceArchive2List, and `disable`/`uninstall` rely
 * on it.
 *
 * `api` is the extension API, needed to read the setting, to identify the archive
 * and to ask about a reinstall; the other parameters are exactly Vortex's
 * installer callback.
 */
async function installAndRegisterArchives(files, extractPath, gameId, progressDelegate,
  choices, unattended, archivePath, details, api) {
  const state = api && api.store ? api.store.getState() : undefined;

  // Handle archives whose content lives inside a single wrapper folder with no
  // Data/ folder in it (e.g. "SmootherFishing/SmootherFishing.ba2"): treat that
  // folder as the mod root so its contents land directly in the game's Data/.
  const wrapper = detectWrapperFolder(files);

  const copies = files.reduce((accum, f) => {
    if (isDirectoryEntry(f) || isDocumentationFile(f)) return accum;

    const destination = sanitizeDestination(stripWrapperFolder(f, wrapper));

    // A destination of '' or 'data' means the entry was only a folder prefix.
    if (!destination || destination.toLowerCase() === 'data') return accum;

    accum.push({ type: 'copy', source: f, destination });
    return accum;
  }, []);

  // DLL proxies and injectors (`dxgi.dll`) belong next to the game executable, so
  // such a mod is deployed with the game-folder mod type instead of into Data/.
  const rootDlls = rootDllsOf(copies);
  const rootMod = rootDlls.length > 0;
  if (rootMod) {
    await refuseDllConflict(state, details, rootDlls, api);
  }

  // A root mod deploys everything next to the executable, so moving its archives into
  // Data/ would move them somewhere the mod does not deploy to.
  const { moved, duplicates } = rootMod
    ? { moved: [], duplicates: [] }
    : moveArchivesToDataRoot(copies);
  if (duplicates.length > 0) {
    await refuseDuplicateArchives(api, state, details, archivePath, duplicates);
  }
  notifyMovedArchives(api, state, details, archivePath, moved);

  const archives = archiveListNames(copies);
  // Only a Data/ mod contributes to sResourceArchive2List: the game loads archives
  // from that folder, and a root mod puts them next to the executable.
  const ba2Files = rootMod ? [] : archives;
  if (rootMod && archives.length > 0) {
    notifyArchivesInGameFolder(api, state, details, archivePath, archives);
  }

  // The archives are what the game will be told to load through
  // sResourceArchive2List, so it is worth knowing what each one is while it is still in
  // the extracted folder. A damaged archive refuses the install; one the reader merely
  // does not implement is reported and installed anyway (see lib/ba2.js).
  if (typeof extractPath === 'string') {
    const inspected = inspectArchives(copies
      .filter((copy) => path.extname(copy.destination).toLowerCase() === ARCHIVE_EXT)
      .map((copy) => ({ name: copy.destination, filePath: path.join(extractPath, copy.source) })));
    const broken = inspected.filter((result) => !result.ok && result.problem === 'broken');
    if (broken.length > 0) {
      await refuseBrokenArchives(api, state, details, archivePath, broken);
    }
    notifyUnreadableArchives(api, state, details, archivePath,
      inspected.filter((result) => !result.ok && result.problem !== 'broken'));
  }

  // Root DLL conflict refusal happens above; plain-mod files get the same check here,
  // because deployment would replace a file another mod is already using.
  if (!rootMod) {
    await refuseFileConflicts(copies, state, details, api, archivePath, extractPath);
  }

  const attributes = [];
  if (rootMod) attributes.push({ type: 'setmodtype', value: MOD_TYPE_ROOT });
  if (ba2Files.length) attributes.push({ type: 'attribute', key: 'ba2archives', value: ba2Files });

  // HUDModLoader only loads the widgets listed in Data/hudmodloader.ini. The names
  // are recorded here so the INI can be maintained from the mod's own archives
  // without a table of mod names in code. A root mod's archives deploy next to the
  // executable, where the game loads neither archives nor this extension's list.
  const hudWidgets = (rootMod || typeof extractPath !== 'string')
    ? []
    : await collectHudWidgets(copies, extractPath);
  if (hudWidgets.length) {
    attributes.push({ type: 'attribute', key: 'hudwidgets', value: hudWidgets });
  }

  // UniMap only loads map books listed in Data/UniMapConfig.xml. The book info
  // is recorded here so the XML can be maintained from the mod's own archives
  // without a table of mod names in code. A root mod's archives deploy next to the
  // executable, where the game loads neither archives nor this extension's list.
  const unimapBooks = (rootMod || typeof extractPath !== 'string')
    ? []
    : await collectUnimapBooks(copies, extractPath);
  if (unimapBooks.length) {
    attributes.push({ type: 'attribute', key: 'unimapbooks', value: unimapBooks });
  }

  // What the mod puts in the game folder, so a later mod that ships one of these
  // names can name it in the conflict message.
  if (rootDlls.length) attributes.push({ type: 'attribute', key: 'rootDlls', value: rootDlls });

  // A mod keeps the deployment root it already had: the type decides where the
  // files are, and an update that no longer ships the DLL does not move them back
  // into Data/.
  const deployToRoot = rootMod || isRootModType(replacedModType(state, details));

  await keepEditedIniFiles(copies, {
    state,
    extractPath,
    details,
    archivePath,
    api,
    unattended,
    isRoot: deployToRoot,
  });

  return { instructions: attributes.concat(copies) };
}

module.exports = {
  sanitizeDestination,
  detectWrapperFolder,
  stripWrapperFolder,
  isDocumentationFile,
  classifyInstall,
  testForArchives,
  installAndRegisterArchives,
};
