'use strict';

// UniMap support: keeps Data/UniMapConfig.xml in step with the installed map books.
//
// UniMap (https://www.nexusmods.com/fallout76/mods/1534) loads map books whose
// definitions are listed in Data/UniMapConfig.xml. A map book is an XML file in
// Data/UniMap_MapBooks/ that describes the maps it holds, one <Map Page="N">
// element per page.
//
// The file itself is XML, not an INI: the books live in the <MapBooks> element,
// and each one is a <MapBook> element with its page count in the <MapPages>
// element that follows it:
//
//   <MapBooks>
//    <MapBook Book="1">UniMap_MapBooks\MapBookSample.xml</MapBook><MapPages Book="1">2</MapPages>
//   </MapBooks>
//
// The Book number is the cycle order of the books in the game, so a new book
// takes the next free number.
//
// The Pitt maps are a list of their own. <MapBooksPitt> holds <MapBookPitt> and
// <MapPagesPitt> elements with their own Book numbers, and a book whose file name
// contains "Pitt" belongs there: the same book in <MapBooks> never shows on the
// map it was made for. Every other book goes in <MapBooks>.
//
// A mod installed through Vortex never adds itself to that file: the installer
// records the map book info on the mod as the `unimapbooks` attribute, and this
// module reads them from the mod's files. A new map book mod therefore works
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
const { withFileQueue, writeTextAtomically } = require('./managed-file');

const UNIMAP_CONFIG = 'UniMapConfig.xml';
const UNIMAP_BOOKS_DIR = 'UniMap_MapBooks';

// The two lists the books live in, each with its own element names and Book
// numbers. The names do not overlap (`<MapBooks\b` does not match
// `<MapBooksPitt`), so one list is read without the other.
const SECTIONS = {
  regular: {
    open: /<MapBooks\b[^>]*>/i,
    close: /<\/MapBooks\s*>/i,
    book: /<MapBook\b([^>]*)>([^<]*)<\/MapBook\s*>/gi,
    pages: /<MapPages\b([^>]*)>([^<]*)<\/MapPages\s*>/gi,
    bookTag: 'MapBook',
    pagesTag: 'MapPages',
  },
  pitt: {
    open: /<MapBooksPitt\b[^>]*>/i,
    close: /<\/MapBooksPitt\s*>/i,
    book: /<MapBookPitt\b([^>]*)>([^<]*)<\/MapBookPitt\s*>/gi,
    pages: /<MapPagesPitt\b([^>]*)>([^<]*)<\/MapPagesPitt\s*>/gi,
    bookTag: 'MapBookPitt',
    pagesTag: 'MapPagesPitt',
  },
};

const DEFAULT_SECTION = 'regular';
const PITT_BOOK_NAME = /pitt/i;

/** The list a map book belongs in, from its file name. */
function sectionOf(name) {
  return PITT_BOOK_NAME.test(String(name || '')) ? 'pitt' : 'regular';
}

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
  const pageMatches = String(xmlContent || '').match(/<Map\s+Page\s*=\s*["'](\d+)["']/gi);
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
 * The map book info recorded on a mod by the installer.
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
 * The <MapBooks> element of a UniMapConfig.xml, with the positions of its tags.
 *
 * The element is found by its tags, not by a line: the file is XML, and a
 * hand-written config may hold everything on one line.
 */
function findMapBooksRegion(content, section = DEFAULT_SECTION) {
  const patterns = SECTIONS[section];
  if (!patterns) return undefined;

  const open = patterns.open.exec(content);
  if (!open) return undefined;

  const close = patterns.close.exec(content.slice(open.index + open[0].length));
  if (!close) return undefined;

  const closeStart = open.index + open[0].length + close.index;
  return {
    openStart: open.index,
    openEnd: open.index + open[0].length,
    closeStart,
    closeEnd: closeStart + close[0].length,
  };
}

/** Every match of an element pattern in a text, with its position in it. */
function elementMatches(text, pattern) {
  const matches = [];
  const regex = new RegExp(pattern.source, pattern.flags);
  let match = regex.exec(text);
  while (match !== null) {
    matches.push({
      attrs: match[1],
      text: match[2],
      full: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
    match = regex.exec(text);
  }
  return matches;
}

/** The Book number of an element, or undefined when it has none. */
function bookNumberOf(attrs) {
  const match = /\bBook\s*=\s*["']?(\d+)["']?/i.exec(String(attrs || ''));
  return match ? parseInt(match[1], 10) : undefined;
}

/**
 * Escapes an element's text for XML.
 *
 * A map book's name is the file name in Data/UniMap_MapBooks/, and a file name may
 * contain `&` or `<`; written raw, one such name makes the whole config invalid and
 * no book loads at all.
 */
function escapeXmlText(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Reverses `escapeXmlText`, so an escaped entry still matches the file name it was
 * written from. `&amp;` goes last, or a literal `&amp;` would turn into `&`.
 */
function unescapeXmlText(value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * The map books listed in a UniMapConfig.xml.
 * Returns an array of { bookNumber, fileName } objects.
 */
function extractMapBookEntries(content, section = DEFAULT_SECTION) {
  const region = findMapBooksRegion(content, section);
  if (!region) return [];

  const inner = content.slice(region.openEnd, region.closeStart);
  return elementMatches(inner, SECTIONS[section].book)
    .map((match) => ({
      bookNumber: bookNumberOf(match.attrs),
      fileName: unescapeXmlText(match.text.trim()),
    }))
    .filter((entry) => entry.fileName.length > 0);
}

/**
 * The page counts listed in a UniMapConfig.xml.
 * Returns an array of { bookNumber, pages } objects.
 */
function extractMapPagesEntries(content, section = DEFAULT_SECTION) {
  const region = findMapBooksRegion(content, section);
  if (!region) return [];

  const inner = content.slice(region.openEnd, region.closeStart);
  return elementMatches(inner, SECTIONS[section].pages)
    .map((match) => ({
      bookNumber: bookNumberOf(match.attrs),
      pages: parseInt(match.text.trim(), 10),
    }))
    .filter((entry) => Number.isFinite(entry.pages));
}

/** The line ending the file uses; Unix when it has none. */
function lineEndingOf(content) {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * The whitespace in front of an element, when it is the first thing on its line.
 */
function indentBefore(text, index) {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const prefix = text.slice(lineStart, index);
  return /^[ \t]*$/.test(prefix) ? prefix : undefined;
}

/**
 * The indentation a new book entry gets.
 *
 * The entries of the existing books are copied, so a new entry looks like the
 * ones around it. A file without entries falls back to the indentation of the
 * <MapBooks> tag plus one level, which is how UniMap writes its own file.
 */
function entryIndent(content, region, section = DEFAULT_SECTION) {
  const inner = content.slice(region.openEnd, region.closeStart);
  const books = elementMatches(inner, SECTIONS[section].book);
  if (books.length > 0) {
    const indent = indentBefore(inner, books[books.length - 1].start);
    if (indent !== undefined) return indent;
  }

  const openIndent = indentBefore(content, region.openStart);
  return `${openIndent === undefined ? '' : openIndent} `;
}

/**
 * Inserts the entries as lines of their own, right before the </MapBooks> tag.
 *
 * When the closing tag shares its line with other content the entries go in
 * front of it instead, which keeps the XML valid either way.
 */
function insertEntries(content, region, entryTexts, indent) {
  if (entryTexts.length === 0) return content;

  const eol = lineEndingOf(content);
  const closeIndent = indentBefore(content, region.closeStart);
  if (closeIndent !== undefined) {
    const block = entryTexts.map((text) => indent + text).join(eol) + eol;
    return content.slice(0, region.closeStart - closeIndent.length)
      + block + content.slice(region.closeStart - closeIndent.length);
  }

  return content.slice(0, region.closeStart) + entryTexts.join('') + content.slice(region.closeStart);
}

/**
 * Drops the lines that held nothing but a removed entry.
 *
 * The removal never takes a line ending with it, so the lines of the original
 * text and of the edited one still line up: a line that is empty now and was
 * not empty before is a line whose entry is gone.
 */
function dropBlankedLines(original, updated) {
  const originalLines = original.split('\n');
  const updatedLines = updated.split('\n');
  if (originalLines.length !== updatedLines.length) return updated;

  const kept = [];
  for (let i = 0; i < updatedLines.length; i++) {
    const blank = updatedLines[i].trim().length === 0;
    const wasBlank = originalLines[i].trim().length === 0;
    if (blank && !wasBlank) continue;
    kept.push(updatedLines[i]);
  }
  return kept.join('\n');
}

/**
 * Adds the entries to one of the two lists and returns what it added.
 *
 * A list the file does not have is not created. UniMap's own UniMapConfig.xml ships
 * <MapBooksPitt>, and an element UniMap did not write is not something this
 * extension can assume it accepts.
 */
function addSectionEntries(content, section, entriesToAdd) {
  const patterns = SECTIONS[section];
  const candidates = [];
  for (const entry of entriesToAdd || []) {
    const name = String((entry && entry.name) || '').trim();
    const pages = Number(entry && entry.pages);
    // A book without a known page count would break the cycle in the game.
    if (name.length === 0 || !Number.isFinite(pages) || pages <= 0) continue;
    candidates.push({ name, pages });
  }
  if (candidates.length === 0) return { content, addedBooks: [], addedPages: [] };

  const region = findMapBooksRegion(content, section);
  if (!region) return { content, addedBooks: [], addedPages: [] };

  const existingBooks = extractMapBookEntries(content, section);
  const usedNumbers = new Set();
  for (const book of existingBooks) {
    if (book.bookNumber !== undefined) usedNumbers.add(book.bookNumber);
  }
  for (const entry of extractMapPagesEntries(content, section)) {
    if (entry.bookNumber !== undefined) usedNumbers.add(entry.bookNumber);
  }

  const listed = new Set(existingBooks.map((book) => normalizeMapBookName(book.fileName)));

  // The next free number: the books are cycled in the order of their numbers,
  // so a new book goes last.
  let nextNumber = 1;
  for (const number of usedNumbers) {
    if (number >= nextNumber) nextNumber = number + 1;
  }

  const entryTexts = [];
  const addedBooks = [];
  const addedPages = [];

  for (const entry of candidates) {
    const name = entry.name;
    const pages = entry.pages;
    const key = normalizeMapBookName(name);
    if (listed.has(key)) continue;

    const fileName = `${UNIMAP_BOOKS_DIR}\\${name}`;
    entryTexts.push(`<${patterns.bookTag} Book="${nextNumber}">${escapeXmlText(fileName)}</${patterns.bookTag}>`
      + `<${patterns.pagesTag} Book="${nextNumber}">${pages}</${patterns.pagesTag}>`);

    addedBooks.push({ bookNumber: nextNumber, fileName });
    addedPages.push({ bookNumber: nextNumber, pages });

    listed.add(key);
    usedNumbers.add(nextNumber);
    nextNumber++;
  }

  if (entryTexts.length === 0) return { content, addedBooks, addedPages };

  const indent = entryIndent(content, region, section);
  return {
    content: insertEntries(content, region, entryTexts, indent),
    addedBooks,
    addedPages,
  };
}

/**
 * Writes the page count of a book that is already listed.
 *
 * A mod update can take a book from 2 pages to 3. The entry stays, so without this
 * the file would keep the old number and the game would cycle a page the book does
 * not have.
 */
function updateSectionPageCounts(content, section, entriesToUpdate) {
  const region = findMapBooksRegion(content, section);
  if (!region) return { content, updated: [] };

  const inner = content.slice(region.openEnd, region.closeStart);
  const numbers = new Map();
  for (const match of elementMatches(inner, SECTIONS[section].book)) {
    const number = bookNumberOf(match.attrs);
    if (number === undefined) continue;
    numbers.set(normalizeMapBookName(unescapeXmlText(match.text.trim())), number);
  }

  const pageElements = new Map();
  for (const match of elementMatches(inner, SECTIONS[section].pages)) {
    const number = bookNumberOf(match.attrs);
    if (number !== undefined) pageElements.set(number, match);
  }

  const ranges = [];
  const updated = [];
  for (const entry of entriesToUpdate) {
    const pages = Number(entry.pages);
    if (!Number.isFinite(pages) || pages <= 0) continue;

    const number = numbers.get(normalizeMapBookName(entry.name));
    if (number === undefined) continue;
    const element = pageElements.get(number);
    if (!element) continue;
    if (parseInt(element.text.trim(), 10) === pages) continue;

    // Only the text is replaced, so the attributes and the rest of the line stay.
    const textStart = element.start + element.full.indexOf('>') + 1;
    ranges.push({ start: textStart, end: textStart + element.text.length, text: String(pages) });
    updated.push({ bookNumber: number, fileName: entry.name, pages });
  }

  if (ranges.length === 0) return { content, updated };

  // Replaced from the back, so the positions of the ranges stay valid.
  ranges.sort((left, right) => right.start - left.start);
  let edited = inner;
  for (const range of ranges) {
    edited = edited.slice(0, range.start) + range.text + edited.slice(range.end);
  }

  return {
    content: content.slice(0, region.openEnd) + edited + content.slice(region.closeStart),
    updated,
  };
}

/**
 * Adds map book entries that are not in the file yet.
 *
 * A book whose file name contains "Pitt" is added to <MapBooksPitt> and every other
 * book to <MapBooks>, each with the next free number of its own list.
 * Returns the modified content and the list of added entries.
 */
function addUnimapEntries(content, entriesToAdd) {
  const groups = { regular: [], pitt: [] };
  for (const entry of entriesToAdd || []) {
    const name = String((entry && entry.name) || '').trim();
    if (name.length === 0) continue;
    groups[sectionOf(name)].push(entry);
  }

  let edited = content;
  const addedBooks = [];
  const addedPages = [];
  for (const section of Object.keys(SECTIONS)) {
    const result = addSectionEntries(edited, section, groups[section]);
    edited = result.content;
    addedBooks.push(...result.addedBooks);
    addedPages.push(...result.addedPages);
  }

  const updatedBooks = [];
  for (const section of Object.keys(SECTIONS)) {
    const result = updateSectionPageCounts(edited, section, groups[section]);
    edited = result.content;
    updatedBooks.push(...result.updated);
  }

  return { content: edited, addedBooks, addedPages, updatedBooks };
}

/**
 * Removes the given map books from one of the two lists.
 *
 * A book is a <MapBook> element and the <MapPages> element that carries its
 * page count; both go, so the numbers of the books that are left stay the
 * numbers the game knows. A <MapPages> that no remaining book claims is removed as
 * well: a <MapBook> element without a `Book` attribute leaves its page count behind
 * when the book goes, and UniMap then cycles a number that has no file.
 */
function removeSectionEntries(content, section, targets) {
  const region = findMapBooksRegion(content, section);
  if (!region || targets.size === 0) {
    return { content, removedBooks: [], removedPages: [] };
  }

  const inner = content.slice(region.openEnd, region.closeStart);
  const remainingNumbers = new Set();
  const ranges = [];
  const removedBooks = [];
  const removedPages = [];

  for (const match of elementMatches(inner, SECTIONS[section].book)) {
    const fileName = unescapeXmlText(match.text.trim());
    const bookNumber = bookNumberOf(match.attrs);

    if (!targets.has(normalizeMapBookName(fileName))) {
      if (bookNumber !== undefined) remainingNumbers.add(bookNumber);
      continue;
    }

    ranges.push({ start: match.start, end: match.end });
    removedBooks.push({ bookNumber, fileName });
  }

  for (const match of elementMatches(inner, SECTIONS[section].pages)) {
    const number = bookNumberOf(match.attrs);
    if (number === undefined || remainingNumbers.has(number)) continue;

    ranges.push({ start: match.start, end: match.end });
    removedPages.push({ bookNumber: number, pages: parseInt(match.text.trim(), 10) });
  }

  if (ranges.length === 0) return { content, removedBooks, removedPages };

  // Removed from the back, so the positions of the ranges stay valid.
  ranges.sort((left, right) => right.start - left.start);
  let edited = inner;
  for (const range of ranges) {
    edited = edited.slice(0, range.start) + edited.slice(range.end);
  }
  edited = dropBlankedLines(inner, edited);

  return {
    content: content.slice(0, region.openEnd) + edited + content.slice(region.closeStart),
    removedBooks,
    removedPages,
  };
}

/**
 * Removes the given map books from both lists.
 *
 * A book is removed from the list it is in, whichever that is: a Pitt book that an
 * earlier version put in <MapBooks> has to go from there too.
 */
function removeUnimapEntries(content, entriesToRemove) {
  const targets = new Set((entriesToRemove || [])
    .map((entry) => normalizeMapBookName(entry && entry.name)));
  if (targets.size === 0) return { content, removedBooks: [], removedPages: [] };

  let edited = content;
  const removedBooks = [];
  const removedPages = [];
  for (const section of Object.keys(SECTIONS)) {
    const result = removeSectionEntries(edited, section, targets);
    edited = result.content;
    removedBooks.push(...result.removedBooks);
    removedPages.push(...result.removedPages);
  }

  return { content: edited, removedBooks, removedPages };
}

/**
 * Reconciles the UniMapConfig.xml with the installed mods.
 */
function reconcileUnimapEntries(content, requiredEntries, prunedEntries) {
  const required = requiredEntries.filter((e) => normalizeMapBookName(e.name).length > 0);
  const requiredKeys = new Set(required.map((e) => normalizeMapBookName(e.name)));
  const toRemove = prunedEntries
    .filter((e) => !requiredKeys.has(normalizeMapBookName(e.name)));

  const pruned = removeUnimapEntries(content, toRemove);
  let edited = pruned.content;
  const moved = [];
  const movedPages = [];

  // A required book that sits in the other list is taken out of that list only. Its
  // copy in the list it belongs in stays, so its Book number does not change.
  for (const section of Object.keys(SECTIONS)) {
    const targets = new Set();
    for (const entry of required) {
      const own = sectionOf(entry.name);
      if (own === section) continue;
      // Without the other list there is nowhere to move the book to, so it stays.
      if (findMapBooksRegion(edited, own) === undefined) continue;
      targets.add(normalizeMapBookName(entry.name));
    }
    if (targets.size === 0) continue;

    const result = removeSectionEntries(edited, section, targets);
    edited = result.content;
    moved.push(...result.removedBooks);
    movedPages.push(...result.removedPages);
  }

  const added = addUnimapEntries(edited, required);

  return {
    content: added.content,
    added: added.addedBooks,
    removed: pruned.removedBooks,
    moved,
    movedPages,
    updated: added.updatedBooks,
  };
}

/**
 * Reads the page count of one map book file.
 *
 * A file that cannot be read has no known page count, and an entry without one
 * would break the cycle in the game, so the book is left out of the config.
 */
async function readMapBookPages(filePath) {
  try {
    const content = await fs.readFileAsync(filePath, 'utf8');
    return parseMapBookXml(content);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('warn', `Could not read the UniMap map book ${path.basename(filePath)}`,
        { error: err.message });
    }
    return 0;
  }
}

/**
 * Collects the map books a mod ships.
 *
 * A book is an .xml file in UniMap_MapBooks/, shipped loose in the mod archive
 * next to the .ba2 files that hold the map textures. The copy destinations are
 * relative to Data/, and the file itself is read from the extracted archive, at
 * the path it had in it.
 */
async function collectUnimapBooks(copies, extractPath) {
  const books = [];
  const seen = new Set();

  for (const copy of copies || []) {
    const destination = String(copy.destination || '').replace(/\\/g, '/');
    const parts = destination.split('/');
    if (parts.length !== 2) continue;
    if (parts[0].toLowerCase() !== UNIMAP_BOOKS_DIR.toLowerCase()) continue;

    const fileName = parts[1];
    if (!fileName.toLowerCase().endsWith('.xml')) continue;

    const key = normalizeMapBookName(fileName);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);

    const pages = await readMapBookPages(path.join(extractPath, copy.source));
    books.push({ name: fileName, pages });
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
 *
 * Reads and writes are queued per file and the write goes through a temporary
 * file: UniMap ships this file, a deployment overwrites it, and the extension
 * edits it in place (see lib/managed-file.js).
 */
function editUnimapConfig(api, edit) {
  const iniFile = unimapConfigPath(api.store.getState());
  if (iniFile === undefined) return Promise.resolve(undefined);

  return withFileQueue(iniFile, () => editUnimapConfigNow(api, iniFile, edit));
}

async function editUnimapConfigNow(api, iniFile, edit) {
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
      await writeTextAtomically(iniFile, result.content);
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

  // A book whose page count is unknown cannot be listed: the game would cycle
  // a number of pages the book does not have. It is left out of the config, but
  // an entry that is already there is not taken away either.
  for (const entry of requiredEntries) {
    if (entry.pages > 0) continue;
    log('warn', `Could not read the page count of the UniMap map book ${entry.name}; `
      + 'it was left out of UniMapConfig.xml');
  }

  const result = await editUnimapConfig(api,
    (content) => reconcileUnimapEntries(content, requiredEntries, removableEntries));

  if (result && findMapBooksRegion(result.content) === undefined) {
    log('warn', `${UNIMAP_CONFIG} has no <MapBooks> element; `
      + 'no map book was added to it');
  }
  // The element is not created: UniMap's own file ships it, and the log is the place
  // to say why a Pitt book stayed out.
  if (result && findMapBooksRegion(result.content, 'pitt') === undefined
    && requiredEntries.some((entry) => sectionOf(entry.name) === 'pitt' && entry.pages > 0)) {
    log('warn', `${UNIMAP_CONFIG} has no <MapBooksPitt> element; `
      + 'The Pitt map books were not added to it');
  }
  if (result && result.added.length > 0) {
    log('info', `Added UniMap map book(s) to ${UNIMAP_CONFIG}: ${result.added.map(b => b.fileName).join(', ')}`);
  }
  if (result && result.moved.length > 0) {
    log('info', `Moved UniMap map book(s) to their own list in ${UNIMAP_CONFIG}: ${result.moved.map(b => b.fileName).join(', ')}`);
  }
  if (result && result.updated.length > 0) {
    log('info', `Updated the page count of UniMap map book(s) in ${UNIMAP_CONFIG}: ${result.updated.map(b => b.fileName).join(', ')}`);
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
  sectionOf,
  parseMapBookXml,
  unimapBooksOf,
  collectUnimapBooks,
  updateUnimapConfig,
  captureUnimapEntriesForRemoval,
  getPrunedUnimapEntries,
  getRequiredUnimapEntries,
  getInactiveUnimapEntries,
  addUnimapEntries,
  removeUnimapEntries,
  reconcileUnimapEntries,
  extractMapBookEntries,
  extractMapPagesEntries,
  findMapBooksRegion,
};
