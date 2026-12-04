'use strict';

// Read-only access to the BA2 archives a Fallout 76 mod ships.
//
// The reader is vendored from ba2-toolkit (GPL-3.0, see
// third_party/ba2-toolkit/VENDORED.md) and bundled into lib/vendor/ba2-toolkit.cjs
// as CommonJS, because Vortex can only load CommonJS and the upstream source is
// TypeScript ESM. `npm run build:vendor` regenerates that file.
//
// Nothing here writes archives: the extension needs to know whether a .ba2 the game
// will be told to load is actually readable, and what is inside it.
//
// An unreadable archive is a normal answer, not an exception: mods are installed by
// other people, and a broken .ba2 must not fail an install that is otherwise fine.

const path = require('node:path');
const { log } = require('vortex-api');

// undefined until the bundle is first needed, null when it could not be loaded.
let bundled;

function loadBundle() {
  if (bundled !== undefined) return bundled;

  try {
    // Loaded lazily so a packaging mistake (bundle missing from the zip) costs the
    // archive checks instead of every use of the extension.
    bundled = require(path.join(__dirname, 'vendor', 'ba2-toolkit.cjs'));
  } catch (err) {
    log('warn', 'The bundled BA2 reader could not be loaded; archive checks are skipped',
      err.message);
    bundled = null;
  }

  return bundled;
}

/** Whether the bundled reader is present. False means every call below is a no-op. */
function isAvailable() {
  return loadBundle() !== null;
}

/** Reads an archive and returns the result, closing the file either way. */
function withArchive(filePath, use) {
  let archive;

  try {
    archive = loadBundle().openArchive(filePath);
    return use(archive);
  } catch (err) {
    return { ok: false, available: true, error: err.message };
  } finally {
    if (archive !== undefined) {
      try {
        archive.close();
      } catch (err) {
        // Closing a reader whose file is already gone is not worth reporting.
      }
    }
  }
}

/**
 * Describes one archive: format version, container kind and how many files it holds.
 *
 * `archive` is the reader's own object, exposed for callers that need the header
 * (compression method, name table offset) — it is closed before this returns, so
 * payload reads are not possible; use `listEntries` for names.
 */
function describeArchive(filePath) {
  if (!isAvailable()) {
    return { ok: false, available: false, error: 'the bundled BA2 reader is missing' };
  }

  return withArchive(filePath, (archive) => ({
    ok: true,
    path: archive.path,
    version: archive.header.version,
    kind: archive.header.kind,
    entryCount: archive.entries.length,
    fileSize: archive.fileSize,
  }));
}

/** Lists the file paths inside one archive, in record order. */
function listEntries(filePath) {
  if (!isAvailable()) {
    return { ok: false, available: false, error: 'the bundled BA2 reader is missing' };
  }

  return withArchive(filePath, (archive) => ({
    ok: true,
    entries: archive.entries.map((entry) => entry.path),
  }));
}

/**
 * Checks the archives of an install and reports what they are.
 *
 * Called while the files are still in the extracted folder, before they are
 * deployed. A .ba2 that cannot be read is still recorded as one of the mod's
 * archives and ends up in sResourceArchive2List, where the game silently loads
 * nothing from it: the log gets the detail, and the installer turns the failures
 * into one notification, because a log line looks like nothing being wrong.
 *
 * `archives` is `[{ name, filePath }]`; resolves to the same list with the result of
 * `describeArchive` merged in. Never throws, never blocks the install.
 */
function inspectArchives(archives) {
  const results = [];
  if (!isAvailable() || !Array.isArray(archives) || archives.length === 0) return results;

  for (const { name, filePath } of archives) {
    const described = describeArchive(filePath);
    results.push({ name, ...described });

    if (!described.ok) {
      log('warn', `The .ba2 file ${name} could not be read and will load nothing in game`,
        described.error);
    }
  }

  const readable = results.filter((result) => result.ok);
  if (readable.length > 0) {
    log('debug', 'BA2 archives of an installed mod', readable.map((result) =>
      `${result.name}: v${result.version} ${result.kind}, ${result.entryCount} files`));
  }

  return results;
}

module.exports = {
  isAvailable,
  describeArchive,
  listEntries,
  inspectArchives,
};
