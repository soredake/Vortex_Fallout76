'use strict';

// Serialized, all-or-nothing writes for the config files the extension maintains
// inside the game folder.
//
// Those files belong to the user: the game reads them, the user edits them, and a
// deployment overwrites some of them. A plain read-edit-write is therefore two
// hazards at once — a crash mid-write leaves half a file, and two refreshes that
// overlap can write a list built from a stale read. Both are handled here, once,
// instead of in every module that maintains one of them.
//
// Fallout76Custom.ini has its own queue in ./custom-ini.js: it also creates the
// file and edits it through a parser, which needs the copy-then-edit dance.

const { fs } = require('vortex-api');

const TEMP_SUFFIX = '.tmp';

// One chain per file, so the HUD list and the UniMap list never wait on each
// other, and a write to one game folder does not block another.
const queues = new Map();

/**
 * Runs `task` after every earlier task for the same file has finished, whether it
 * succeeded or not. Resolves to what `task` returned and rejects with its error,
 * so a caller still sees its own failure; the chain itself never rejects.
 */
function withFileQueue(file, task) {
  const previous = queues.get(file) || Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.then(() => undefined, () => undefined);
  queues.set(file, settled);
  // Forget the chain once nothing newer is queued, so the map does not keep a key
  // for every path ever written.
  settled.then(() => {
    if (queues.get(file) === settled) queues.delete(file);
  });
  return run;
}

/**
 * Writes through a temporary file and renames it into place, so a crash or a full
 * disk leaves the previous content, never half of the new one.
 *
 * The rename replaces the existing file, which is why the temp file has to be in
 * the same folder: a rename across volumes is a copy, which is not atomic.
 */
async function writeTextAtomically(file, content) {
  const tempPath = file + TEMP_SUFFIX;

  try {
    await fs.writeFileAsync(tempPath, content, 'utf8');
    await fs.renameAsync(tempPath, file);
  } catch (err) {
    try {
      await fs.removeAsync(tempPath);
    } catch (cleanupError) {
      // A leftover .tmp is harmless; the write error above is what matters.
    }
    throw err;
  }
}

module.exports = {
  TEMP_SUFFIX,
  withFileQueue,
  writeTextAtomically,
};
