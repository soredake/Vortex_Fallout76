'use strict';

// Root DLL mods refuse a conflict outright (lib/root-mod.js): the game loads one
// `dxgi.dll`, so a second copy would silently replace the first mod. Plain mods deploy
// into `Data/`, where overlapping files are normal and Vortex resolves them by load
// order, so their conflicts are only reported: what is worth knowing is which other
// mod already deploys the file, and that is not visible in the install result.

const { util } = require('vortex-api');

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

module.exports = {
  findDeployedFileConflicts,
  conflictMessage,
};
