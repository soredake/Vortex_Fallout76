'use strict';

const path = require('path');
const semver = require('semver');
const { actions, fs, log, selectors, util } = require('vortex-api');

const {
  ARCHIVE_EXT,
  DLL_MOD_VERSION,
  GAME_ID,
  HUD_WIDGETS_VERSION,
  MOD_TYPE_ROOT,
  UNIMAP_BOOKS_VERSION,
} = require('./game');
const { normalizeHudName, widgetNameFromPath, widgetNamesFromArchive } =
  require('./hudmodloader');
const { isHudModLoaderWidget } = require('./swf');
const { UNIMAP_BOOKS_DIR, normalizeMapBookName, parseMapBookXml } =
  require('./unimap');

// The installer started recording `ba2archives` on every mod in 2.0.0; mods
// installed by older versions have no attribute, so the INI cannot list them.
const MIGRATION_TARGET_VERSION = '2.0.0';

const DLL_EXT = '.dll';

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

  const stagingFolder = selectors.installPathForGame(state, GAME_ID);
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

/**
 * Walks one staged mod folder and returns the .ba2 paths it contains, relative to the
 * folder.
 *
 * The staging folder is laid out the way the mod deploys into Data/, so the relative
 * path is the name sResourceArchive2List needs (see `archiveListNames` in
 * lib/installer.js); a mod that keeps `ModName/Mod.ba2` is listed as
 * `ModName\Mod.ba2`, not as `Mod.ba2`, which the game would not find.
 */
async function collectArchives(modPath) {
  const archives = [];
  await util.walk(modPath, (iterPath) => {
    if (path.extname(iterPath).toLowerCase() === ARCHIVE_EXT) {
      archives.push(path.relative(modPath, iterPath).replace(/[\\/]+/g, '\\'));
    }
  });
  return archives;
}

/**
 * Switches mods that ship a DLL at their root to the game-folder mod type.
 *
 * Before 2.5.0 the installer had no idea about DLL proxies, so XSCAL and its
 * relatives were staged as `Data/` mods and deployed to `Data/dxgi.dll`, where the
 * game never looks for them. The staged files are already what they should be;
 * only the type is wrong, so the repair records the type and the DLL names (which
 * the conflict message uses) and leaves the staging folder alone. Vortex moves the
 * files into the game folder on the next deployment.
 *
 * It repairs exactly what a reinstall with this version would do, because the
 * detection mirrors the installer's rule: a DLL at the root of the mod, or in the
 * single packaging wrapper folder the installer strips. Idempotent, so a mod that
 * already has the type is skipped, and version-gated so it only runs for installs
 * made before DLL mods existed.
 */
async function migrateDllMods(api, oldVersion) {
  if (semver.gte(oldVersion || '0.0.1', DLL_MOD_VERSION)) return;

  const state = api.getState();
  const stagingFolder = selectors.installPathForGame(state, GAME_ID);
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], undefined);

  if (typeof stagingFolder !== 'string' || stagingFolder.length === 0) return;
  if (mods === undefined || Object.keys(mods).length === 0) return;

  // State changes dispatched before the UI is up are dropped, the same reason the
  // 2.0.0 migration waits.
  await api.awaitUI();

  const repaired = [];
  for (const [modId, mod] of Object.entries(mods)) {
    if (!mod || typeof mod.installationPath !== 'string'
      || mod.installationPath.length === 0) {
      continue;
    }
    if (mod.type === MOD_TYPE_ROOT) continue;

    try {
      const dlls = await rootDllsInStaging(path.join(stagingFolder, mod.installationPath));
      if (dlls.length === 0) continue;

      api.store.dispatch(actions.setModType(GAME_ID, modId, MOD_TYPE_ROOT));
      api.store.dispatch(actions.setModAttribute(GAME_ID, modId, 'rootDlls', dlls));
      repaired.push(modName(mod, modId));
    } catch (err) {
      log('warn', 'Could not repair a mod that deploys a DLL into the game folder', {
        mod: modId,
        error: err && err.message ? err.message : String(err),
      });
    }
  }

  if (repaired.length === 0) return;

  log('info', 'Moved DLL mods to the game-folder mod type', repaired);
  if (typeof api.sendNotification === 'function') {
    api.sendNotification({
      id: 'fallout76-dll-mod-repair',
      type: 'info',
      title: 'DLL mods now install into the game folder',
      message: `Moved to the game folder: ${repaired.join(', ')}. Fallout 76 loads `
        + 'DLLs from there, not from Data/, so these mods loaded nothing before. '
        + 'Deploy to apply the change.',
    });
  }
}

function modName(mod, modId) {
  const attributes = (mod && mod.attributes) || {};
  return attributes.name || attributes.modName || modId;
}

/**
 * Records the HUD widget names of mods installed before 2.6.1.
 *
 * The installer started deriving those names from a mod's loose interface SWFs and
 * its .ba2 archives in 2.6.0; the 2.6.1 gate re-scans those installs with the
 * HUDMenu-host rule. Older installs have `ba2archives` but no `hudwidgets`, so their
 * lines would never appear in Data/hudmodloader.ini. The staging folder still holds
 * the files, so the names are read once here and stored on the mod the same way. A
 * mod already carrying the attribute, or one that deploys into the game folder
 * (whose archives the game never loads), is skipped.
 */
async function migrateHudWidgets(api, oldVersion) {
  if (semver.gte(oldVersion || '0.0.1', HUD_WIDGETS_VERSION)) return;

  const state = api.getState();
  const stagingFolder = selectors.installPathForGame(state, GAME_ID);
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], undefined);

  if (typeof stagingFolder !== 'string' || stagingFolder.length === 0) return;
  if (mods === undefined || Object.keys(mods).length === 0) return;

  // State changes dispatched before the UI is up are dropped, the same reason the
  // other migrations wait.
  await api.awaitUI();

  for (const [modId, mod] of Object.entries(mods)) {
    if (!mod || typeof mod.installationPath !== 'string'
      || mod.installationPath.length === 0) {
      continue;
    }
    if (mod.type === MOD_TYPE_ROOT) continue;
    if (Array.isArray(util.getSafe(mod, ['attributes', 'hudwidgets'], undefined))) continue;

    try {
      const modPath = path.join(stagingFolder, mod.installationPath);
      // Mirrors the installer's rule: a mod that ships a root DLL deploys into the
      // game folder, where its archives never load.
      if ((await rootDllsInStaging(modPath)).length > 0) continue;

      const widgets = await hudWidgetsInStaging(modPath);
      if (widgets.length > 0) {
        api.store.dispatch(actions.setModAttribute(GAME_ID, modId, 'hudwidgets', widgets));
      }
    } catch (err) {
      log('warn', 'Could not read the HUD widget names of an installed mod', {
        mod: modId,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
}

/**
 * Records the UniMap map books of mods installed before 2.6.0.
 *
 * The installer started recording a mod's map books in 2.6.0; older installs have
 * `ba2archives` but no `unimapbooks`, so their books would never be listed in
 * Data/UniMapConfig.xml. The staging folder still holds the files, so the books
 * are read once here and stored on the mod the same way. A mod already carrying
 * the attribute, or one that deploys into the game folder (whose archives the
 * game never loads), is skipped.
 */
async function migrateUnimapBooks(api, oldVersion) {
  if (semver.gte(oldVersion || '0.0.1', UNIMAP_BOOKS_VERSION)) return;

  const state = api.getState();
  const stagingFolder = selectors.installPathForGame(state, GAME_ID);
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], undefined);

  if (typeof stagingFolder !== 'string' || stagingFolder.length === 0) return;
  if (mods === undefined || Object.keys(mods).length === 0) return;

  // State changes dispatched before the UI is up are dropped, the same reason the
  // other migrations wait.
  await api.awaitUI();

  for (const [modId, mod] of Object.entries(mods)) {
    if (!mod || typeof mod.installationPath !== 'string'
      || mod.installationPath.length === 0) {
      continue;
    }
    if (mod.type === MOD_TYPE_ROOT) continue;
    if (Array.isArray(util.getSafe(mod, ['attributes', 'unimapbooks'], undefined))) continue;

    try {
      const modPath = path.join(stagingFolder, mod.installationPath);
      // Mirrors the installer's rule: a mod that ships a root DLL deploys into the
      // game folder, where its archives never load.
      if ((await rootDllsInStaging(modPath)).length > 0) continue;

      const books = await mapBooksInStaging(modPath);
      if (books.length > 0) {
        api.store.dispatch(actions.setModAttribute(GAME_ID, modId, 'unimapbooks', books));
      }
    } catch (err) {
      log('warn', 'Could not read the UniMap map books of an installed mod', {
        mod: modId,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
}

/**
 * The map books one staged mod provides.
 *
 * A book is an .xml file in a UniMap_MapBooks folder, shipped loose next to the
 * .ba2 files that hold the map textures. The folder may sit at the root of the
 * mod or under the Data/ prefix the installer strips on deployment, so both are
 * found. The page count comes from the book's own <Map Page="N"> elements.
 */
async function mapBooksInStaging(modPath) {
  const candidates = [];

  await util.walk(modPath, (iterPath) => {
    const relative = path.relative(modPath, iterPath).replace(/[\\/]+/g, '/');
    const parts = relative.split('/');
    if (parts.length < 2) return;
    if (parts[parts.length - 2].toLowerCase() !== UNIMAP_BOOKS_DIR.toLowerCase()) return;
    if (!parts[parts.length - 1].toLowerCase().endsWith('.xml')) return;
    candidates.push({ name: parts[parts.length - 1], file: iterPath });
  });

  const books = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const key = normalizeMapBookName(candidate.name);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);

    let pages = 0;
    try {
      pages = parseMapBookXml(await fs.readFileAsync(candidate.file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        log('warn', 'Could not read a staged UniMap map book', {
          file: candidate.file,
          error: err && err.message ? err.message : String(err),
        });
      }
    }
    books.push({ name: candidate.name, pages });
  }

  return books;
}

/** Every file under `root` with the given extension, as absolute paths. */
async function stagedFilesWithExtension(root, extension) {
  const files = [];
  for (const entry of await readDir(root)) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await stagedFilesWithExtension(target, extension));
    } else if (path.extname(entry.name).toLowerCase() === extension) {
      files.push(target);
    }
  }
  return files;
}

/** The .ba2 files anywhere inside a staged mod folder. */
function stagedArchiveFiles(root) {
  return stagedFilesWithExtension(root, ARCHIVE_EXT);
}

/**
 * Widget names one staged mod provides, read from its loose files and from its
 * archive entries. Never throws for an unreadable archive: it contributes nothing.
 */
async function hudWidgetsInStaging(modPath) {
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

  // A HUD mod can ship interface/<name>.swf loose in its archive instead of inside
  // a .ba2, and an install from before 2.6.0 has both forms on disk in staging.
  // The ActionScript is what tells a widget from the game's own interface SWF.
  for (const file of await stagedFilesWithExtension(modPath, '.swf')) {
    const relative = path.relative(modPath, file).replace(/[\\/]+/g, '/');
    const name = widgetNameFromPath(relative);
    if (name === undefined) continue;

    let data;
    try {
      data = await fs.readFileAsync(file);
    } catch (err) {
      log('warn', 'Could not read a staged HUD widget', {
        file,
        error: err && err.message ? err.message : String(err),
      });
      continue;
    }

    if (isHudModLoaderWidget(data)) add([name]);
  }

  for (const file of await stagedArchiveFiles(modPath)) {
    add(widgetNamesFromArchive(file));
  }

  return widgets;
}

function isDllFile(name) {
  return path.extname(String(name || '')).toLowerCase() === DLL_EXT;
}

async function readDir(dir) {
  try {
    return await fs.readdirAsync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/**
 * DLL names a staged mod deploys into the game folder; empty when it is a Data/ mod.
 *
 * The wrapper case (`XSCAL/dxgi.dll`) counts because the installer strips that
 * folder, which is what would put the DLL at the root on a reinstall.
 */
async function rootDllsInStaging(modPath) {
  const entries = await readDir(modPath);

  const atRoot = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter(isDllFile);
  if (atRoot.length > 0) return atRoot;

  const folders = entries.filter((entry) => entry.isDirectory()
    && entry.name.toLowerCase() !== 'data');
  if (folders.length !== 1) return [];

  const inner = await readDir(path.join(modPath, folders[0].name));
  return inner
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter(isDllFile);
}

module.exports = { migrate200, migrateDllMods, migrateHudWidgets, migrateUnimapBooks };
