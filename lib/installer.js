'use strict';

const path = require('path');
const { ARCHIVE_EXT, GAME_ID, STANDARD_DATA_DIRS } = require('./game');

// File extensions that mean "this folder holds a mod root", used only to decide
// whether a single top-level folder is a packaging wrapper. `.ini` is deliberately
// absent: a config file alone is not evidence of a mod root, and treating it as one
// flattened `ModName/config.ini` into Data/ and lost the folder the mod expected.
const MOD_ROOT_EXTENSIONS = ['.ba2', '.esm', '.esp', '.cdx'];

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
 * Builds the install instructions for a Fallout 76 mod.
 *
 * Every .ba2 in the archive is recorded on the mod as `ba2archives`; that
 * attribute is the only record of what a mod contributes to
 * sResourceArchive2List, and `disable`/`uninstall` rely on it.
 */
function installAndRegisterArchives(files) {
  const ba2Files = [...new Set(
    files
      .filter((f) => !isDirectoryEntry(f))
      .filter((f) => path.extname(f).toLowerCase() === ARCHIVE_EXT)
      .map((f) => path.basename(f))
  )];

  const instructions = ba2Files.length
    ? [{ type: 'attribute', key: 'ba2archives', value: ba2Files }]
    : [];

  // Handle archives whose content lives inside a single wrapper folder with no
  // Data/ folder in it (e.g. "SmootherFishing/SmootherFishing.ba2"): treat that
  // folder as the mod root so its contents land directly in the game's Data/.
  const wrapper = detectWrapperFolder(files);

  const fileInstructions = files.reduce((accum, f) => {
    if (isDirectoryEntry(f)) return accum;

    const destination = sanitizeDestination(stripWrapperFolder(f, wrapper));

    // A destination of '' or 'data' means the entry was only a folder prefix.
    if (!destination || destination.toLowerCase() === 'data') return accum;

    accum.push({ type: 'copy', source: f, destination });
    return accum;
  }, []);

  return Promise.resolve({ instructions: instructions.concat(fileInstructions) });
}

module.exports = {
  sanitizeDestination,
  detectWrapperFolder,
  stripWrapperFolder,
  testForArchives,
  installAndRegisterArchives,
};
