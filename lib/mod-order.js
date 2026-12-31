'use strict';

// Order overrides for sResourceArchive2List, read from mod-order.txt next to
// the platform's custom INI.
//
// Fallout 76 gives priority to the last archive in sResourceArchive2List: when two
// archives ship the same file, the later one wins. A few mods only work when they
// are loaded after everything else, and that is a rule about specific archives, so
// it belongs in a file the user can edit rather than in code. HUDModLoader
// (https://www.nexusmods.com/fallout76/mods/3144) has to be last; with the text chat
// mod installed, ChatMod.ba2 has to be last instead, which is why both names ship
// in the default file.

const { fs, log } = require('vortex-api');

const { archiveOrderPath, ARCHIVE_ORDER_FILE } = require('./game');

/**
 * Shipped contents of mod-order.txt.
 *
 * Entries are moved to the end of the archive list, in the order written, so the
 * last line wins. HUDModLoader stays last on its own, and ChatMod.ba2 (Text Chat)
 * takes the final slot when both are installed, which is what that mod's page asks
 * for. Deleting a line from the file removes that override.
 */
const DEFAULT_MOD_ORDER = [
  '# Archives listed here load after every other archive in sResourceArchive2List.',
  '# The last line wins, because Fallout 76 lets the last archive in that list',
  '# override files shipped by earlier ones.',
  '#',
  '# HUDModLoader must be last: https://www.nexusmods.com/fallout76/mods/3144',
  '# Text Chat needs ChatMod.ba2 last instead, so it comes after HUDModLoader.',
  '# Remove a line to drop that override; lines starting with # or ; are ignored.',
  '# Fallout 76 archive order defaults: pipboy-v1',
  '# Pip-Boy compatibility order and Camp Swap Lock before BuffsMeter:',
  'BetterInventory-UO.ba2',
  'InventOmaticPipboy-UO.ba2',
  'ImprovedPipboyStats.ba2',
  'CampSwapLock.ba2',
  'BuffsMeter.ba2',
  'HUDModLoader.ba2',
  'ChatMod.ba2',
  '',
].join('\n');

/**
 * Reads the archive names out of the order file's text: one per line, trimmed,
 * ignoring blank lines and `#` / `;` comments. Order is preserved.
 */
function parseModOrder(text) {
  return String(text || '')
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith(';'));
}

/** An archive path with one separator and no leading one, for comparing names. */
function normalizeArchivePath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

/**
 * The path an archive name denotes, with its file-name extension dropped and
 * lower-cased, so `TextChat/ChatMod.ba2` and `TextChat/ChatMod` name one archive.
 */
function archiveBaseName(value) {
  const normalized = normalizeArchivePath(value);
  const slash = normalized.lastIndexOf('/');
  const base = slash === -1 ? normalized : normalized.slice(slash + 1);
  const dot = base.lastIndexOf('.');
  const baseName = dot === -1 ? base : base.slice(0, dot);
  const dir = slash === -1 ? '' : normalized.slice(0, slash);
  return (dir.length > 0 ? `${dir}/` : '') + baseName;
}

/**
 * Whether an archive-list entry answers to a name from mod-order.txt.
 *
 * The list holds paths relative to Data, so a mod that keeps its archive in a
 * subfolder is listed as `TextChat\ChatMod.ba2`, while the order file names archives
 * the way they appear in Data (`ChatMod.ba2`). Separators are normalised on both
 * sides, because `/` and `\` mean the same folder and a user editing the file may
 * write either; the file-name part of a bare name is compared extension-insensitively,
 * because the two spellings come from two different places. A folder-qualified name
 * is a full path and is compared as such.
 */
function matchesArchiveName(archive, name) {
  const wanted = normalizeArchivePath(name);
  const entry = normalizeArchivePath(archive);
  const wantedBase = archiveBaseName(wanted);
  const entryBase = archiveBaseName(entry);
  if (wantedBase.length === 0) return false;

  const wantedDir = wanted.slice(0, wanted.lastIndexOf('/'));
  const entryDir = entry.slice(0, entry.lastIndexOf('/'));
  const wantedFile = wantedBase.slice(wantedBase.lastIndexOf('/') + 1);
  const entryFile = entryBase.slice(entryBase.lastIndexOf('/') + 1);

  // A bare name (no folder) matches an archive anywhere; a folder-qualified name
  // is a full path, so the folder has to agree too.
  if (wanted.includes('/') && wantedDir !== entryDir) return false;

  // The file-name part of both spellings is compared, extension-insensitively, so
  // `ChatMod` answers to `chatmod.BA2`.
  return wantedFile === entryFile;
}

/**
 * Moves the listed archives to the end of `archives`, in the order they were
 * listed; everything else keeps its current order.
 *
 * Names are matched case-insensitively, because Windows file names are, but the
 * spelling already in the list is what gets written back. Names in the order file
 * that no installed mod provides are ignored, so the file can name HUDModLoader
 * whether or not it is installed, and duplicates are dropped.
 */
function applyArchiveOrder(archives, priority) {
  if (!priority || priority.length === 0) return archives;

  const moved = new Set();
  const trailing = [];
  for (const name of priority) {
    for (const archive of archives) {
      const key = archive.toLowerCase();
      if (moved.has(key) || !matchesArchiveName(archive, name)) continue;
      moved.add(key);
      trailing.push(archive);
    }
  }

  return archives
    .filter((archive) => !moved.has(archive.toLowerCase()))
    .concat(trailing);
}

/**
 * Creates the order file if missing and adds the current recommended entries once
 * to an existing file, leaving existing lines and their order intact.
 *
 * Never throws: without the file the archive list still works, it is just sorted by
 * name instead of following the user's order, so a failure is logged rather than
 * turned into a notification.
 */
async function ensureModOrderFile() {
  const orderPath = archiveOrderPath();

  try {
    const text = await fs.readFileAsync(orderPath, 'utf8');
    const marker = '# Fallout 76 archive order defaults: pipboy-v1';
    if (text.split(/\r\n|\r|\n/).some((line) => line.trim() === marker)) return;

    const names = parseModOrder(text.replace(/^\ufeff/, ''));
    const recommended = [
      'BetterInventory-UO.ba2', 'InventOmaticPipboy-UO.ba2',
      'ImprovedPipboyStats.ba2', 'CampSwapLock.ba2', 'BuffsMeter.ba2',
    ];
    const missing = recommended.filter((name) => !names.some((entry) => matchesArchiveName(name, entry)));
    const newline = (text.match(/\r\n|\r|\n/) || ['\n'])[0];
    const linePattern = /[^\r\n]*(?:\r\n|\r|\n|$)/g;
    let match;
    let offset = -1;
    while ((match = linePattern.exec(text)) && match[0]) {
      const entry = match[0].replace(/^\ufeff/, '').trim();
      if (entry && !entry.startsWith('#') && !entry.startsWith(';')
        && (matchesArchiveName('HUDModLoader.ba2', entry) || matchesArchiveName('ChatMod.ba2', entry))) {
        offset = match.index;
        break;
      }
    }
    const block = [marker, ...missing].join(newline);
    let updated;
    if (offset >= 0) {
      const bom = offset === 0 && text.startsWith('\ufeff') ? '\ufeff' : '';
      updated = text.slice(0, offset) + bom + block + newline + text.slice(offset + bom.length);
    } else {
      const separator = text && !/[\r\n]$/.test(text) ? newline : '';
      updated = text + separator + block + newline;
    }
    await fs.writeFileAsync(orderPath, updated);
    log('info', `Updated ${ARCHIVE_ORDER_FILE} with recommended archive entries`);
    return;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', `Could not read ${ARCHIVE_ORDER_FILE}`, err);
      return;
    }
  }

  try {
    await fs.writeFileAsync(orderPath, DEFAULT_MOD_ORDER);
    log('info', `Created ${ARCHIVE_ORDER_FILE} with the default archive order`);
  } catch (err) {
    log('error', `Could not create ${ARCHIVE_ORDER_FILE}`, err);
  }
}

/**
 * Returns the archive names listed in mod-order.txt, or an empty list when the file
 * is missing or unreadable. A broken order file must not block the INI rewrite.
 */
async function readModOrder() {
  try {
    return parseModOrder(await fs.readFileAsync(archiveOrderPath(), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', `Could not read ${ARCHIVE_ORDER_FILE}`, err);
    }
    return [];
  }
}

module.exports = {
  DEFAULT_MOD_ORDER,
  parseModOrder,
  applyArchiveOrder,
  matchesArchiveName,
  ensureModOrderFile,
  readModOrder,
};
