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
// A failed read is a normal answer, not an exception: mods are installed by other
// people. What it means differs, though, and `classifyProblem` is the whole rule: an
// archive whose own bytes are wrong refuses the install, because the game loads
// nothing from it, while a layout this reader does not implement is only reported,
// because the game may read it fine.

const nodeFs = require('node:fs');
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

// The reader reports every problem as a plain Error, and its messages are the only
// thing that says which kind it is. Damage to the archive's own bytes leaves the game
// with nothing to load; a layout the reader does not implement only leaves *us* unable
// to read it, and those must not block a mod that works in game.
const BROKEN_MESSAGES = [
  /file is too small to be a BA2 archive/,
  /not a BA2 archive \(magic/,
  /truncated .*header/,
  /implausible file count/,
  /record table needs \d+ bytes/,
  /unexpected end of archive inside the record table/,
  /name table offset \d+ is outside/,
  /name table is truncated at record/,
  /read past end of archive/,
  // Compressed payloads that do not decode are damage too: the bytes are there
  // but wrong, so the game loads nothing usable from the entry. These only fire
  // on payload reads, which the extension does not do today; the lists still
  // keep them classified so a future reader call cannot mislabel them.
  /inflate failed/,
  /LZ4-decoded/,
  /LZ4:/,
];

const LIMIT_MESSAGES = [
  /unsupported BA2 version/,
  /unsupported archive type/,
  /GNMF archives \(PlayStation textures\) are not supported/,
  /only single 0x10 byte chunks are supported/,
  /unsupported texture chunk header size/,
  /only zlib \(0\) and LZ4 \(3\) are supported/,
  /cannot be written as DDS/,
];

// test/ba2.test.js walks these lists: every pattern must either match an error a
// fixture actually produces, or still appear in the vendored source — so an
// upstream update that rewords an error surfaces as a failing test, not as a
// silent reclassification of damage into a warning.
/**
 * What kind of problem a failed read is.
 *
 * - `broken`: the archive's bytes are wrong — a bad magic, a header or table that runs
 *   past the end, a name table that does not fit, a compressed payload that does not
 *   decode. The game loads nothing usable from it.
 * - `limit`: the archive is in a layout this reader does not implement (another BA2
 *   version, PlayStation textures, unusual chunk layouts, other texture chunk header
 *   sizes, an unknown codec). The game may read it, so it must not block the install.
 * - `unknown`: anything else, including a file that could not be opened at all. Treated
 *   like a limit on purpose: refusing an install on a check we do not understand would
 *   block mods that are fine.
 */
function classifyProblem(error) {
  const message = String(error || '');
  if (BROKEN_MESSAGES.some((pattern) => pattern.test(message))) return 'broken';
  if (LIMIT_MESSAGES.some((pattern) => pattern.test(message))) return 'limit';
  return 'unknown';
}

/** Reads an archive and returns the result, closing the file either way. */
function withArchive(filePath, use) {
  let archive;

  try {
    archive = loadBundle().openArchive(filePath);
    return use(archive);
  } catch (err) {
    return {
      ok: false,
      available: true,
      error: err.message,
      problem: classifyProblem(err.message),
    };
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
 * payload reads are not possible; use `listEntries` for names or `readEntries` for
 * selected payloads.
 */
function describeArchive(filePath) {
  if (!isAvailable()) {
    return {
      ok: false,
      available: false,
      error: 'the bundled BA2 reader is missing',
      problem: 'unknown',
    };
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

// Reading an archive is not free, and the installer looks at the same deployed
// archives on every install that ships one. A name table is used again until the
// file's size or modification time changes, which is what a new deployment does.
const ENTRY_CACHE_LIMIT = 200;
const entryCache = new Map();

/** The size and modification time of a file, or undefined when it cannot be read. */
function fileStamp(filePath) {
  try {
    const stat = nodeFs.statSync(filePath);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch (err) {
    return undefined;
  }
}

function cachedEntries(filePath, stamp) {
  const hit = entryCache.get(filePath);
  if (hit !== undefined && hit.stamp === stamp) return hit.result;
  return undefined;
}

function rememberEntries(filePath, stamp, result) {
  if (entryCache.size >= ENTRY_CACHE_LIMIT) {
    // Oldest first: the map keeps insertion order.
    const oldest = entryCache.keys().next();
    if (!oldest.done) entryCache.delete(oldest.value);
  }
  entryCache.set(filePath, { stamp, result });
  return result;
}

/** Lists the file paths inside one archive, in record order. */
function listEntries(filePath) {
  if (!isAvailable()) {
    return {
      ok: false,
      available: false,
      error: 'the bundled BA2 reader is missing',
      problem: 'unknown',
    };
  }

  const key = path.resolve(filePath);
  const stamp = fileStamp(key);
  // No stamp means the file cannot be stat'ed, so the read below reports the reason.
  if (stamp !== undefined) {
    const cached = cachedEntries(key, stamp);
    if (cached !== undefined) return cached;
  }

  const result = withArchive(filePath, (archive) => ({
    ok: true,
    entries: archive.entries.map((entry) => entry.path),
  }));

  return stamp === undefined ? result : rememberEntries(key, stamp, result);
}

/**
 * Reads the bytes of selected entries of one archive.
 *
 * `predicate` receives each entry path and decides whether to read it, so callers
 * can avoid decompressing files they do not need. An entry whose payload cannot be
 * read is skipped: one damaged member must not hide the rest, and a caller that
 * inspects contents can treat the missing member as "not recognised".
 */
function readEntries(filePath, predicate) {
  if (!isAvailable()) {
    return {
      ok: false,
      available: false,
      error: 'the bundled BA2 reader is missing',
      problem: 'unknown',
    };
  }

  return withArchive(filePath, (archive) => {
    const entries = [];
    for (const entry of archive.entries) {
      if (typeof predicate === 'function' && !predicate(entry.path)) continue;
      try {
        entries.push({ path: entry.path, data: archive.readEntry(entry) });
      } catch (err) {
        log('debug', `Could not read ${entry.path} from an archive`, err.message);
      }
    }
    return { ok: true, entries };
  });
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
 * `describeArchive` merged in, including the `problem` that says whether the archive is
 * damaged or merely in a layout the reader does not implement. Never throws: the
 * installer decides what each problem means for the install.
 */
function inspectArchives(archives) {
  const results = [];
  if (!isAvailable() || !Array.isArray(archives) || archives.length === 0) return results;

  for (const { name, filePath } of archives) {
    const described = describeArchive(filePath);
    results.push({ name, ...described });

    if (!described.ok) {
      log('warn', `The .ba2 file ${name} could not be read (${described.problem})`,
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
  readEntries,
  inspectArchives,
  BROKEN_MESSAGES,
  LIMIT_MESSAGES,
};
