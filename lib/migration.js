'use strict';

const path = require('path');
const semver = require('semver');
const { actions, log, selectors, util } = require('vortex-api');

const { ARCHIVE_EXT, GAME_ID } = require('./game');

// The installer started recording `ba2archives` on every mod in 2.0.0; mods
// installed by older versions have no attribute, so the INI cannot list them.
const MIGRATION_TARGET_VERSION = '2.0.0';

/**
 * Backfills the `ba2archives` attribute for mods installed before 2.0.0.
 *
 * Resolves once every mod has been checked. The previous implementation wrapped
 * each folder walk in `new Promise((resolve, reject) => { util.walk(...).then(...) })`
 * whose executor never called resolve, so the migration hung forever; the awaited
 * loop below keeps it finite. A mod whose folder cannot be walked is logged and
 * skipped rather than aborting the whole migration.
 */
async function migrate200(api, oldVersion) {
  if (semver.gte(oldVersion || '0.0.1', MIGRATION_TARGET_VERSION)) return;

  const state = api.getState();
  const discovery = util.getSafe(state, ['settings', 'gameMode', 'discovered', GAME_ID], undefined);
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], undefined);

  // Not managed yet, or nothing installed: nothing to migrate.
  if (!discovery || !discovery.path) return;
  if (mods === undefined || Object.keys(mods).length === 0) return;

  const stagingFolder = selectors.installPath(state);
  const modList = Object.keys(mods).map((key) => mods[key]);

  // Activation may still be in progress; registering mod attributes too early is
  // discarded by Vortex.
  await api.awaitUI();

  for (const mod of modList) {
    try {
      const archives = await collectArchives(path.join(stagingFolder, mod.installationPath));
      if (archives.length) {
        api.store.dispatch(actions.setModAttribute(GAME_ID, mod.id, 'ba2archives', archives));
      }
    } catch (err) {
      log('warn', 'Could not collect BA2 archives during the 2.0.0 migration', {
        mod: mod.id,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
}

/** Walks one staged mod folder and returns the .ba2 file names it contains. */
async function collectArchives(modPath) {
  const archives = [];
  await util.walk(modPath, (iterPath) => {
    if (path.extname(iterPath).toLowerCase() === ARCHIVE_EXT) {
      archives.push(path.basename(iterPath));
    }
  });
  return archives;
}

module.exports = { MIGRATION_TARGET_VERSION, migrate200, collectArchives };
