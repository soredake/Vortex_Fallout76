'use strict';

// Root DLL mods refuse a conflict outright (lib/root-mod.js): the game loads one
// `dxgi.dll`, so a second copy would silently replace the first mod. Plain mods deploy
// into `Data/`, where overlapping files are normal and Vortex resolves them by load
// order, so their conflicts are only reported: what is worth knowing is which other
// mod already deploys the file, and that is not visible in the install result.

const { util } = require('vortex-api');

const SWF_EXT = '.swf';

/** A manifest path and an install destination compare equal regardless of casing. */
function fileKey(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

function modName(mod, modId) {
  const attributes = (mod && mod.attributes) || {};
  return attributes.name || attributes.modName || modId;
}

/** Mod names by installation path, which is what the deployment manifest records. */
function namesByInstallationPath(state, gameId) {
  const names = new Map();
  const mods = util.getSafe(state, ['persistent', 'mods', gameId], {});

  for (const [modId, mod] of Object.entries(mods)) {
    if (!mod || typeof mod.installationPath !== 'string') continue;
    names.set(mod.installationPath.toLowerCase(), modName(mod, modId));
  }

  return names;
}

/**
 * Files this install would share with a file Vortex already deploys.
 *
 * `manifest` is Vortex's deployment manifest for the default mod type (the one that
 * deploys into `Data/`). Its `relPath` is relative to Data, like a plain mod's copy
 * destination, and its `source` is the installation path of the mod that deployed it,
 * so the owner can be named. Files of the version being replaced are ignored: Vortex
 * removes that mod before the install, so they are not in the new mod's way.
 *
 * Resolves to `[{ file, name }]`, empty when nothing overlaps. `name` is undefined for
 * a source no current mod record matches (a mod installed by an older Vortex, or a
 * merged deployment).
 */
function findDeployedFileConflicts(copies, manifest, options = {}) {
  const { state, gameId, replacedInstallationPath } = options;
  const files = manifest && Array.isArray(manifest.files) ? manifest.files : [];

  const deployedBy = new Map();
  for (const file of files) {
    if (!file || typeof file.relPath !== 'string' || typeof file.source !== 'string') continue;
    if (replacedInstallationPath !== undefined
      && file.source.toLowerCase() === replacedInstallationPath.toLowerCase()) {
      continue;
    }

    const key = fileKey(file.relPath);
    if (!deployedBy.has(key)) deployedBy.set(key, file.source);
  }
  if (deployedBy.size === 0) return [];

  const names = namesByInstallationPath(state, gameId);
  const seen = new Set();
  const conflicts = [];

  for (const copy of copies) {
    const key = fileKey(copy.destination);
    if (seen.has(key) || !deployedBy.has(key)) continue;

    seen.add(key);
    const source = deployedBy.get(key);
    conflicts.push({ file: copy.destination, name: names.get(source.toLowerCase()) });
  }

  return conflicts;
}

function isSwfPath(relPath) {
  return String(relPath || '').toLowerCase().endsWith(SWF_EXT);
}

/**
 * SWF conflicts the deployment manifest cannot see: files packed inside `.ba2`
 * archives.
 *
 * The manifest records the archive itself, not its members, so two mods can ship
 * different archives that both contain `interface/foo.swf` without any destination
 * overlapping. The game loads one of them and silently ignores the other, so this is
 * checked like a plain-file conflict.
 *
 * `archives` is this install's `[{ archive, entries }]`, `deployed` is the archives
 * other mods deploy (`[{ archive, source, entries }]`), and `copies`/`manifest` add
 * the loose-file side so a packed SWF also collides with a loose one.
 *
 * Resolves to `[{ file, archive, name, otherArchive }]`, empty when nothing overlaps.
 * `archive` is undefined for a loose file; `otherArchive` is undefined when the file
 * already deployed is loose.
 */
function findArchiveFileConflicts(copies, manifest, archives, deployed, options = {}) {
  const { state, gameId, replacedInstallationPath } = options;
  const names = namesByInstallationPath(state, gameId);
  const deployedBy = new Map();

  const deployedFiles = manifest && Array.isArray(manifest.files) ? manifest.files : [];
  for (const file of deployedFiles) {
    if (!file || !isSwfPath(file.relPath) || typeof file.source !== 'string') continue;
    if (replacedInstallationPath !== undefined
      && file.source.toLowerCase() === replacedInstallationPath.toLowerCase()) {
      continue;
    }

    const key = fileKey(file.relPath);
    if (!deployedBy.has(key)) {
      deployedBy.set(key, { name: names.get(file.source.toLowerCase()), archive: undefined });
    }
  }

  for (const archive of deployed) {
    if (!archive || !Array.isArray(archive.entries)) continue;
    for (const entry of archive.entries) {
      if (!isSwfPath(entry)) continue;

      const key = fileKey(entry);
      if (deployedBy.has(key)) continue;
      const name = archive.source === undefined
        ? undefined
        : names.get(String(archive.source).toLowerCase());
      deployedBy.set(key, { name, archive: archive.archive });
    }
  }

  const provided = new Map();
  for (const copy of copies) {
    if (!copy || !isSwfPath(copy.destination)) continue;

    const key = fileKey(copy.destination);
    if (!provided.has(key)) provided.set(key, { file: copy.destination, archive: undefined });
  }
  for (const archive of archives) {
    if (!archive || !Array.isArray(archive.entries)) continue;
    for (const entry of archive.entries) {
      if (!isSwfPath(entry)) continue;

      const key = fileKey(entry);
      if (!provided.has(key)) provided.set(key, { file: entry, archive: archive.archive });
    }
  }

  const conflicts = [];
  for (const [key, supplied] of provided) {
    const owner = deployedBy.get(key);
    if (!owner) continue;
    conflicts.push({ ...supplied, name: owner.name, otherArchive: owner.archive });
  }

  return conflicts;
}

/**
 * Paths this install's archives hold that an archive another mod deploys holds too.
 *
 * Two archives with the same member are normal: the later archive in
 * sResourceArchive2List wins. This only reports the overlap, so a mod that appears to
 * do nothing can be traced in the log; it never refuses an install.
 *
 * Resolves to `[{ file, archive, otherArchive }]`, empty when nothing overlaps.
 */
function findArchiveOverlaps(archives, deployed) {
  const provided = new Map();
  for (const archive of archives) {
    if (!archive || !Array.isArray(archive.entries)) continue;
    for (const entry of archive.entries) {
      const key = fileKey(entry);
      if (!provided.has(key)) provided.set(key, { file: entry, archive: archive.archive });
    }
  }

  const overlaps = [];
  const seen = new Set();
  for (const archive of deployed) {
    if (!archive || !Array.isArray(archive.entries)) continue;
    for (const entry of archive.entries) {
      const key = fileKey(entry);
      const mine = provided.get(key);
      if (mine === undefined) continue;

      const pair = `${key}|${archive.archive}`;
      if (seen.has(pair)) continue;
      seen.add(pair);
      overlaps.push({ ...mine, otherArchive: archive.archive });
    }
  }

  return overlaps;
}

/** The message shown for plain-mod conflicts. */
function conflictMessage(conflicts) {
  // A texture mod can share thousands of paths, and a notification that long is not
  // readable, so the first few are named and the rest are only counted.
  const shown = conflicts.slice(0, 5);
  const found = shown.map(({ file, name }) => (name === undefined
    ? `${file} is already provided by another mod.`
    : `${file} is already provided by "${name}".`));
  const rest = conflicts.length > shown.length
    ? ` ${conflicts.length - shown.length} more file(s) also conflict.`
    : '';

  return `${found.join(' ')}${rest} Two mods cannot provide the same file. Disable the `
    + 'other mod and deploy so its file is removed, then install this mod again.';
}

/** The message shown when a packed SWF collides with another mod's file. */
function archiveConflictMessage(conflicts) {
  const shown = conflicts.slice(0, 5);
  const found = shown.map(({ file, archive, name, otherArchive }) => {
    const supplied = archive === undefined ? file : `${file} (in ${archive})`;
    const owner = name === undefined ? 'another mod' : `"${name}"`;
    const ownerWhere = otherArchive === undefined ? owner : `${owner} in ${otherArchive}`;
    return `${supplied} is already provided by ${ownerWhere}.`;
  });
  const rest = conflicts.length > shown.length
    ? ` ${conflicts.length - shown.length} more SWF(s) also conflict.`
    : '';

  return `${found.join(' ')}${rest} Two mods cannot provide the same SWF. Disable the `
    + 'other mod and deploy so its archive is removed, then install this mod again.';
}

module.exports = {
  findDeployedFileConflicts,
  findArchiveFileConflicts,
  findArchiveOverlaps,
  conflictMessage,
  archiveConflictMessage,
};
