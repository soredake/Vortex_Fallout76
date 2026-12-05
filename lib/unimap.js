'use strict';

// UniMap support: keeps Data/UniMapConfig.xml in step with the installed map books.
//
// UniMap (https://www.nexusmods.com/fallout76/mods/1534) loads map books whose
// definitions are listed in Data/UniMapConfig.xml. A map book consists of an XML
// file in UniMap_MapBooks/ that describes the map, and the number of pages it
// contains. The game resolves an entry in UniMapConfig.xml as a file in Data/.
//
// A mod installed through Vortex never adds itself to that file: the installer
// records the map book info on the mod as the `unimapbooks` attribute, and this
// module reads them from the mod's archives. A new map book mod therefore works
// without an extension update.
//
// UniMap ships its own UniMapConfig.xml with sample entries, and a deployment
// copies that file back into Data/. Deleting an entry once would not stick, so
// the map books of an uninstalled mod are remembered in the extension settings
// (`unimapPrunedBooks`) and removed again after every deployment until the mod
// is installed again. A disabled mod is still installed, so its entries are
// removed from its own record while it stays disabled. Entries this module knows
// nothing about — the shipped entries of mods that are not installed, hand-written
// entries, other map extenders — are never touched.

const path = require('path');
const { fs, log, selectors, util } = require('vortex-api');

const { GAME_ID, SETTING_UNIMAP_PRUNED, SET_UNIMAP_PRUNED } = require('./game');
const { listEntries } = require('./ba2');

const UNIMAP_CONFIG = 'UniMapConfig.xml';
const UNIMAP_BOOKS_DIR = 'UniMap_MapBooks';
const MAP_BOOKS_SECTION = 'MapBooks';
const MAP_PAGES_SECTION = 'MapPages';

// "UniMap_MapBooks/Example.xml" -> "example"
function normalizeMapBookName(value) {
  const fileName = String(value || '').trim()
    .replace(/^.*[\\/]/, '') // Strip directory path
    .replace(/\.xml$/i, ''); // Strip extension
  return fileName.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Parses a map book XML file to extract the number of pages.
 * The XML format has <Map Page="N"> elements; the highest page number is the page count.
 *
 * Pure, so the rule can be tested without an archive.
 */
function parseMapBookXml(xmlContent) {
  const pageMatches = xmlContent.match(/<Map\s+Page\s*=\s*["'](\d+)["']/gi);
  if (!pageMatches || pageMatches.length === 0) return 0;

  let maxPage = 0;
  for (const match of pageMatches) {
    const pageMatch = match.match(/Page\s*=\s*["'](\d+)["']/i);
    if (pageMatch) {
      const pageNum = parseInt(pageMatch[1], 10);
      if (pageNum > maxPage) maxPage = pageNum;
    }
  }
  return maxPage;
}

/**
 * Reads map book info from a .ba2 archive.
 * Returns an array of { name: 'bookname', pages: N } objects.
 */
async function mapBooksFromArchive(filePath) {
  const listed = listEntries(filePath);
  if (!listed.ok) return [];

  const books = [];
  const seen = new Set();

  for (const entry of listed.entries || []) {
    const normalizedPath = String(entry || '').replace(/\\/g, '/');
    const parts = normalizedPath.split('/');

    // Look for XML files directly in UniMap_MapBooks/
    if (parts.length !== 2) continue;
    if (parts[0].toLowerCase() !== UNIMAP_BOOKS_DIR.toLowerCase()) continue;
    if (!parts[1].toLowerCase().endsWith('.xml')) continue;

    const fileName = parts[1];
    const key = normalizeMapBookName(fileName);
    if (key.length === 0 || seen.has(key)) continue;

    // Read the XML content from the archive
    let xmlContent = '';
    try {
      // The entry is stored in the BA2; we need to extract it to read
      // For now, we'll rely on the installer having extracted the files
      // The actual reading happens from extracted files
    } catch (e) {
      // Ignore read errors
    }

    // We'll parse from extracted files in collectUnimapBooks
    seen.add(key);
    books.push({ name: fileName, pages: 0 }); // Pages filled in later from extracted file
  }

  return books;
}

/**
 * Map book info recorded on a mod by the installer.
 */
function unimapBooksOf(mod) {
  const books = util.getSafe(mod, ['attributes', 'unimapbooks'], undefined);
  if (!Array.isArray(books)) return [];
  return books
    .filter((book) => book && typeof book === 'object' && typeof book.name === 'string')
    .map((book) => ({
      name: String(book.name).trim(),
      pages: typeof book.pages === 'number' ? book.pages : 0,
    }))
    .filter((book) => book.name.length > 0);
}

/**
 * Reads UniMapConfig.xml and parses it into sections.
 * Preserves formatting: line endings, BOM, and no rewrite when nothing changed.
 */
function readUnimapConfig(content) {
  const hasBom = content.charCodeAt(0) === 0xFEFF;
  const body = hasBom ? content.slice(1) : content;
  const lines = body.length > 0 ? body.split(/\r?\n/) : [];
  const endsWithNewline = body.endsWith('\n');
  if (endsWithNewline) lines.pop();

  return {
    hasBom,
    eol: body.includes('\r\n') ? '\r\n' : '\n',
    endsWithNewline,
    lines,
  };
}

function writeUnimapConfig(doc, lines) {
  const body = lines.join(doc.eol)
    + ((doc.endsWithNewline && (lines.length > 0)) ? doc.eol : '');
  return (doc.hasBom ? '\uFEFF' : '') + body;
}

/**
 * Finds a section in the INI content and returns its start/end line indices.
 */
function findSection(doc, sectionName) {
  const sectionHeader = `[${sectionName}]`;
  let start = -1;
  let end = -1;

  for (let i = 0; i < doc.lines.length; i++) {
    const line = doc.lines[i].trim();
    if (line.toLowerCase() === sectionHeader.toLowerCase()) {
      start = i;
      // Find the next section or end of file
      for (let j = i + 1; j < doc.lines.length; j++) {
        if (doc.lines[j].trim().startsWith('[')) {
          end = j;
          break;
        }
      }
      if (end === -1) end = doc.lines.length;
      break;
    }
  }

  return { start, end };
}

/**
 * Extracts map book entries from the MapBooks section.
 * Returns an array of { bookNumber, fileName } objects.
 */
function extractMapBookEntries(doc) {
  const { start, end } = findSection(doc, MAP_BOOKS_SECTION);
  if (start === -1) return [];

  const entries = [];
  const bookRegex = /<MapBook\s+Book\s*=\s*["'](\d+)["']\s*>([^<]+)<\/MapBook>/i;

  for (let i = start + 1; i < end; i++) {
    const line = doc.lines[i].trim();
    const match = line.match(bookRegex);
    if (match) {
      entries.push({
        bookNumber: parseInt(match[1], 10),
        fileName: match[2].trim(),
      });
    }
  }

  return entries;
}

/**
 * Extracts map pages entries from the MapPages section.
 * Returns an array of { bookNumber, pages } objects.
 */
function extractMapPagesEntries(doc) {
  const { start, end } = findSection(doc, MAP_PAGES_SECTION);
  if (start === -1) return [];

  const entries = [];
  const pageRegex = /<MapPages\s+Book\s*=\s*["'](\d+)["']\s*>(\d+)<\/MapPages>/i;

  for (let i = start + 1; i < end; i++) {
    const line = doc.lines[i].trim();
    const match = line.match(pageRegex);
    if (match) {
      entries.push({
        bookNumber: parseInt(match[1], 10),
        pages: parseInt(match[2], 10),
      });
    }
  }

  return entries;
}

/**
 * Adds map book entries that are not in the file yet.
 * Returns the modified content and the list of added entries.
 */
function addUnimapEntries(content, entriesToAdd) {
  const doc = readUnimapConfig(content);
  const existingBooks = extractMapBookEntries(doc);
  const existingPages = extractMapPagesEntries(doc);

  const existingBookNums = new Set(existingBooks.map((b) => b.bookNumber));
  const existingBookFiles = new Set(existingBooks.map((b) => normalizeMapBookName(b.fileName)));
  const existingPageNums = new Set(existingPages.map((p) => p.bookNumber));

  const addedBooks = [];
  const addedPages = [];

  // Find the next available book number
  let nextBookNumber = 1;
  while (existingBookNums.has(nextBookNumber)) nextBookNumber++;

  // Ensure sections exist before we try to insert
  ensureSections(doc);

  for (const entry of entriesToAdd) {
    const key = normalizeMapBookName(entry.name);
    if (key.length === 0 || existingBookFiles.has(key)) continue;

    // Add to MapBooks section
    const bookLine = `<MapBook Book="${nextBookNumber}">${UNIMAP_BOOKS_DIR}\\${entry.name}</MapBook>`;
    const pageLine = `<MapPages Book="${nextBookNumber}">${entry.pages}</MapPages>`;

    // Insert before the end of MapBooks section
    const { end: booksEnd } = findSection(doc, MAP_BOOKS_SECTION);
    if (booksEnd > 0) {
      doc.lines.splice(booksEnd, 0, bookLine);
      // Adjust pages section end index since we inserted a line before it
      const { start: pagesStart, end: pagesEnd } = findSection(doc, MAP_PAGES_SECTION);
      if (pagesStart > booksEnd) {
        // Pages section is after books section, so its indices shift
        doc.lines.splice(pagesEnd, 0, pageLine);
      }
    }

    addedBooks.push({ bookNumber: nextBookNumber, fileName: entry.name });
    addedPages.push({ bookNumber: nextBookNumber, pages: entry.pages });

    existingBookNums.add(nextBookNumber);
    existingBookFiles.add(key);
    existingPageNums.add(nextBookNumber);
    nextBookNumber++;
  }

  return { content: addedBooks.length > 0 ? writeUnimapConfig(doc, doc.lines) : content, addedBooks, addedPages };
}

/**
 * Removes the given map book entries from the file.
 */
function removeUnimapEntries(content, entriesToRemove) {
  const doc = readUnimapConfig(content);

  // Build a map from book number to normalized filename for pages section matching
  const bookNumToFileName = new Map();
  const { start: booksStart, end: booksEnd } = findSection(doc, MAP_BOOKS_SECTION);
  if (booksStart !== -1) {
    const bookRegex = /<MapBook\s+Book\s*=\s*["'](\d+)["']\s*>([^<]+)<\/MapBook>/i;
    for (let i = booksStart + 1; i < booksEnd; i++) {
      const line = doc.lines[i].trim();
      const match = line.match(bookRegex);
      if (match) {
        bookNumToFileName.set(parseInt(match[1], 10), normalizeMapBookName(match[2]));
      }
    }
  }

  const targetBooks = new Set(entriesToRemove.map((e) => normalizeMapBookName(e.name)));
  const targetPages = new Set(entriesToRemove.map((e) => normalizeMapBookName(e.name)));

  const removedBooks = [];
  const removedPages = [];

  // Remove from MapBooks section
  if (booksStart !== -1) {
    const bookRegex = /<MapBook\s+Book\s*=\s*["'](\d+)["']\s*>([^<]+)<\/MapBook>/i;
    const keptBooks = [];
    for (let i = booksStart + 1; i < booksEnd; i++) {
      const line = doc.lines[i].trim();
      const match = line.match(bookRegex);
      if (match && targetBooks.has(normalizeMapBookName(match[2]))) {
        removedBooks.push({ bookNumber: parseInt(match[1], 10), fileName: match[2].trim() });
      } else {
        keptBooks.push(doc.lines[i]);
      }
    }
    // Rebuild lines: header + kept + rest
    const beforeBooks = doc.lines.slice(0, booksStart + 1);
    const afterBooks = doc.lines.slice(booksEnd);
    doc.lines = [...beforeBooks, ...keptBooks, ...afterBooks];
  }

  // Remove from MapPages section - match by book number using the filename map
  const { start: pagesStart, end: pagesEnd } = findSection(doc, MAP_PAGES_SECTION);
  if (pagesStart !== -1) {
    const pageRegex = /<MapPages\s+Book\s*=\s*["'](\d+)["']\s*>(\d+)<\/MapPages>/i;
    const keptPages = [];
    for (let i = pagesStart + 1; i < pagesEnd; i++) {
      const line = doc.lines[i].trim();
      const match = line.match(pageRegex);
      if (match) {
        const bookNum = parseInt(match[1], 10);
        const fileName = bookNumToFileName.get(bookNum);
        if (fileName && targetPages.has(fileName)) {
          removedPages.push({ bookNumber: bookNum, pages: parseInt(match[2], 10) });
        } else {
          keptPages.push(doc.lines[i]);
        }
      } else {
        keptPages.push(doc.lines[i]);
      }
    }
    const beforePages = doc.lines.slice(0, pagesStart + 1);
    const afterPages = doc.lines.slice(pagesEnd);
    doc.lines = [...beforePages, ...keptPages, ...afterPages];
  }

  return { content: (removedBooks.length > 0 || removedPages.length > 0) ? writeUnimapConfig(doc, doc.lines) : content, removedBooks, removedPages };
}

/**
 * Reconciles the UniMapConfig.xml with the installed mods.
 */
function reconcileUnimapEntries(content, requiredEntries, prunedEntries) {
  const required = new Set(requiredEntries.map((e) => normalizeMapBookName(e.name)));
  const toRemove = prunedEntries.filter((e) => !required.has(normalizeMapBookName(e.name)));

  const removed = removeUnimapEntries(content, toRemove);
  const added = addUnimapEntries(removed.content, requiredEntries);

  return {
    content: added.content,
    added: added.addedBooks,
    removed: removed.removedBooks,
  };
}

/**
 * Ensures the MapBooks and MapPages sections exist in the document.
 */
function ensureSections(doc) {
  const hasBooks = findSection(doc, MAP_BOOKS_SECTION).start !== -1;
  const hasPages = findSection(doc, MAP_PAGES_SECTION).start !== -1;

  if (!hasBooks || !hasPages) {
    // Find a good place to insert - after the last section or at the end
    let insertAt = doc.lines.length;
    for (let i = doc.lines.length - 1; i >= 0; i--) {
      if (doc.lines[i].trim().startsWith('[')) {
        insertAt = i + 1;
        // Find end of this section
        for (let j = i + 1; j < doc.lines.length; j++) {
          if (doc.lines[j].trim().startsWith('[')) {
            insertAt = j;
            break;
          }
        }
        break;
      }
    }

    const sectionsToAdd = [];
    if (!hasBooks) sectionsToAdd.push(`[${MAP_BOOKS_SECTION}]`, '');
    if (!hasPages) sectionsToAdd.push(`[${MAP_PAGES_SECTION}]`, '');

    if (sectionsToAdd.length > 0) {
      doc.lines.splice(insertAt, 0, ...sectionsToAdd);
    }
  }
}

/**
 * Reads the user's map book XML files from the extracted mod to get page counts.
 */
async function readMapBookPages(extractPath, bookFileNames) {
  const pages = {};
  for (const fileName of bookFileNames) {
    const filePath = path.join(extractPath, UNIMAP_BOOKS_DIR, fileName);
    try {
      const content = await fs.readFileAsync(filePath, 'utf8');
      pages[fileName] = parseMapBookXml(content);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        log('warn', `Could not read UniMap book file ${fileName}`, { error: err.message });
      }
      pages[fileName] = 0;
    }
  }
  return pages;
}

/**
 * Collects map book info from an install's copies and extracted files.
 */
async function collectUnimapBooks(copies, extractPath) {
  const books = [];
  const seen = new Set();

  // First, find all XML files in UniMap_MapBooks/ from the copies (destinations)
  const bookFiles = copies
    .filter((copy) => {
      const dest = copy.destination.replace(/\\/g, '/');
      return dest.toLowerCase().startsWith(UNIMAP_BOOKS_DIR.toLowerCase() + '/')
        && dest.toLowerCase().endsWith('.xml');
    })
    .map((copy) => {
      const parts = copy.destination.replace(/\\/g, '/').split('/');
      return parts[parts.length - 1];
    });

  // Read page counts from extracted files
  const pagesMap = await readMapBookPages(extractPath, bookFiles);

  for (const fileName of bookFiles) {
    const key = normalizeMapBookName(fileName);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);

    books.push({
      name: fileName,
      pages: pagesMap[fileName] || 0,
    });
  }

  return books;
}

/**
 * Data/UniMapConfig.xml of the managed game installation, if it is known.
 */
function unimapConfigPath(state) {
  const gamePath = util.getSafe(state,
    ['settings', 'gameMode', 'discovered', GAME_ID, 'path'], undefined);
  return typeof gamePath === 'string' && gamePath.length > 0
    ? path.join(gamePath, 'Data', UNIMAP_CONFIG)
    : undefined;
}

/**
 * The profile of the active game, if Fallout 76 is the game being managed.
 */
function activeProfile(state) {
  const profileId = selectors.activeProfileId(state);
  const profile = util.getSafe(state, ['persistent', 'profiles', profileId], undefined);
  return profile && profile.gameId === GAME_ID ? profile : undefined;
}

/**
 * Map book entries of mods that are installed but not enabled in the active profile.
 */
function getInactiveUnimapEntries(state, profile) {
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  const modState = util.getSafe(profile, ['modState'], {});
  const entries = [];
  const seen = new Set();

  for (const [modId, mod] of Object.entries(mods || {})) {
    if (!mod) continue;
    if (util.getSafe(modState, [modId, 'enabled'], false)) continue;

    for (const book of unimapBooksOf(mod)) {
      const key = normalizeMapBookName(book.name);
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      entries.push(book);
    }
  }

  return entries;
}

/**
 * Map book entries required by all mods that are installed and enabled in a profile.
 */
function getRequiredUnimapEntries(state, profile) {
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  const modState = util.getSafe(profile, ['modState'], {});
  const entries = [];
  const seen = new Set();

  for (const modId of Object.keys(modState)) {
    if (!util.getSafe(modState, [modId, 'enabled'], false)) continue;
    const mod = mods[modId];
    if (!mod) continue;

    for (const book of unimapBooksOf(mod)) {
      const key = normalizeMapBookName(book.name);
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      entries.push(book);
    }
  }

  return entries;
}

/**
 * The map book entries remembered for uninstalled mods, as stored in the settings.
 */
function getPrunedUnimapEntries(state) {
  const pruned = util.getSafe(state,
    ['settings', GAME_ID, SETTING_UNIMAP_PRUNED], []);
  return Array.isArray(pruned)
    ? pruned.filter((e) => e && typeof e === 'object' && typeof e.name === 'string')
    : [];
}

/**
 * Reports an INI problem as an error notification.
 */
function notifyIniError(api, id, title, err) {
  if (!api || typeof api.sendNotification !== 'function') return;
  const detail = err && err.message
    ? `${err.code ? err.code + ' - ' : ''}${err.message}`
    : 'unknown error';
  api.sendNotification({
    id,
    type: 'error',
    title,
    message: `${detail}. UniMap map books may not load until this is fixed.`,
  });
}

/**
 * Reads Data/UniMapConfig.xml, hands its content to `edit` and writes the result
 * back only when it changed.
 */
async function editUnimapConfig(api, edit) {
  const state = api.store.getState();
  const iniFile = unimapConfigPath(state);
  if (iniFile === undefined) return undefined;

  let content;
  try {
    content = await fs.readFileAsync(iniFile, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', `Could not read ${UNIMAP_CONFIG}`, err);
      notifyIniError(api, 'fallout76-unimap-read-error',
        `Could not read ${UNIMAP_CONFIG}`, err);
    }
    return undefined;
  }

  const result = edit(content);
  if (result.content !== content) {
    try {
      await fs.writeFileAsync(iniFile, result.content, 'utf8');
    } catch (err) {
      log('error', `Could not update ${UNIMAP_CONFIG}`, err);
      notifyIniError(api, 'fallout76-unimap-write-error',
        `Could not update ${UNIMAP_CONFIG}`, err);
      return undefined;
    }
  }

  return result;
}

/**
 * Makes sure every installed and enabled mod's map books are listed in Data/UniMapConfig.xml,
 * and that the entries of uninstalled mods are not.
 */
async function updateUnimapConfig(api) {
  const state = api.store.getState();
  const profile = activeProfile(state);
  if (!profile) return;

  const requiredEntries = getRequiredUnimapEntries(state, profile);
  const removableEntries = getPrunedUnimapEntries(state).concat(getInactiveUnimapEntries(state, profile));

  const result = await editUnimapConfig(api,
    (content) => reconcileUnimapEntries(content, requiredEntries, removableEntries));

  if (result && result.added.length > 0) {
    log('info', `Added UniMap map book(s) to ${UNIMAP_CONFIG}: ${result.added.map(b => b.fileName).join(', ')}`);
  }
  if (result && result.removed.length > 0) {
    log('info', `Removed UniMap map book(s) from ${UNIMAP_CONFIG}: ${result.removed.map(b => b.fileName).join(', ')}`);
  }
}

/**
 * Remembers the map book entries of mods Vortex is about to uninstall.
 */
function captureUnimapEntriesForRemoval(api, gameId, modIds, options) {
  if (gameId !== GAME_ID) return;
  if (options && options.willBeReplaced === true) return;
  if (!Array.isArray(modIds) || modIds.length === 0) return;

  const state = api.store.getState();
  const mods = util.getSafe(state, ['persistent', 'mods', GAME_ID], {});
  const captured = [];

  for (const modId of modIds) {
    const mod = mods[modId];
    if (!mod) continue;
    captured.push(...unimapBooksOf(mod));
  }
  if (captured.length === 0) return;

  const seen = new Set(getPrunedUnimapEntries(state).map((e) => normalizeMapBookName(e.name)));
  const pruned = getPrunedUnimapEntries(state);
  for (const entry of captured) {
    const key = normalizeMapBookName(entry.name);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    pruned.push(entry);
  }

  api.store.dispatch({ type: SET_UNIMAP_PRUNED, payload: pruned });
}

module.exports = {
  UNIMAP_CONFIG,
  UNIMAP_BOOKS_DIR,
  normalizeMapBookName,
  parseMapBookXml,
  unimapBooksOf,
  collectUnimapBooks,
  updateUnimapConfig,
  captureUnimapEntriesForRemoval,
  getPrunedUnimapEntries,
  addUnimapEntries,
  removeUnimapEntries,
  reconcileUnimapEntries,
  extractMapBookEntries,
  extractMapPagesEntries,
  readUnimapConfig,
  writeUnimapConfig,
};