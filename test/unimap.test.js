'use strict';

// Tests for the UniMap integration (Data/UniMapConfig.xml).
//
// The file is XML: the books live in the <MapBooks> element, and each one is a
// <MapBook> element with its page count in the <MapPages> element that follows
// it. The map book info comes from the mods' own UniMap_MapBooks/ XML files, so
// most cases build a mod with the `unimapbooks` attribute the installer
// records, and the installer cases read a real XML fixture. Everything runs in
// plain Node: index.js is loaded with stubbed Vortex modules (test/helpers) and
// the game folder is a temporary directory.

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');
const stub = install();
stub.modules['vortex-api'].selectors.activeProfileId = () => 'profile1';

const unimap = require(path.join(__dirname, '..', 'lib', 'unimap.js'));
const { installAndRegisterArchives } = require(path.join(__dirname, '..', 'lib', 'installer.js'));
const {
  GAME_ID,
  SETTING_UNIMAP_PRUNED,
  SET_UNIMAP_PRUNED,
} = require(path.join(__dirname, '..', 'lib', 'game.js'));

test.after(() => stub.restore());

let gamePath;

test.beforeEach(() => {
  gamePath = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-unimap-'));
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
});

test.afterEach(() => {
  nodeFs.rmSync(gamePath, { recursive: true, force: true });
});

const UNIMAP_CONFIG_PATH = () => path.join(gamePath, 'Data', 'UniMapConfig.xml');

// What UniMap ships: the sample book, the sample Pitt book and the settings.
// The books are on a line of their own, indented one level deeper than the
// element that holds them.
const SHIPPED_CONFIG = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<UniMap Creator="Unikko" Site="https://www.nexusmods.com/fallout76/mods/1534" Ver="1">',
  '',
  ' <UniMapVersion>1.3</UniMapVersion>',
  '',
  ' <MapBooks>',
  '  <MapBook Book="1">UniMap_MapBooks\\MapBookSample.xml</MapBook><MapPages Book="1">2</MapPages>',
  ' </MapBooks>',
  '',
  ' <MapBooksPitt>',
  '  <MapBookPitt Book="1">UniMap_MapBooks\\MapBookPittSample.xml</MapBookPitt><MapPagesPitt Book="1">1</MapPagesPitt>',
  ' </MapBooksPitt>',
  '',
  ' <Settings>',
  '  <Display>',
  '   <DispMapBookName>yes</DispMapBookName>',
  '  </Display>',
  ' </Settings>',
  '',
  '</UniMap>',
  '',
].join('\r\n');

// The shape UniMap 1.3.13 ships: LF line endings, one-space indentation, the Pitt list
// after the regular one, and a <MapBook> element of its own inside <Settings> for the
// key bindings. That second element must not be read as a book, and the settings must
// not be touched.
const REAL_SHAPE_CONFIG = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<UniMap Creator="Unikko" Site="https://www.nexusmods.com/fallout76/mods/1534" Ver="1">',
  '',
  ' <UniMapVersion>1.3</UniMapVersion>',
  '',
  ' <MapBooks>',
  '  <MapBook Book="1">UniMap_MapBooks/MapBookSample.xml</MapBook><MapPages Book="1">2</MapPages>',
  ' </MapBooks>',
  '',
  ' <MapBooksPitt>',
  '  <MapBookPitt Book="1">UniMap_MapBooks/MapBookPittSample.xml</MapBookPitt><MapPagesPitt Book="1">2</MapPagesPitt>',
  ' </MapBooksPitt>',
  '',
  ' <QuickFT>',
  '  <Activate>yes</Activate>',
  ' </QuickFT>',
  '',
  ' <Settings>',
  '  <MapBook>',
  '   <CycleMapBook>no</CycleMapBook>',
  '   <ForwardKeyCode>36</ForwardKeyCode>',
  '  </MapBook>',
  '  <MapPage>',
  '   <CycleMapPage>no</CycleMapPage>',
  '  </MapPage>',
  ' </Settings>',
  '',
  '</UniMap>',
  '',
].join('\n');

function writeConfig(content) {
  nodeFs.writeFileSync(UNIMAP_CONFIG_PATH(), content, 'utf8');
}

function readConfig() {
  return nodeFs.readFileSync(UNIMAP_CONFIG_PATH(), 'utf8');
}

function modWithBooks(books) {
  return { installationPath: 'staging folder', attributes: { unimapbooks: books } };
}

function makeState({ mods = {}, modState = {}, profileGameId = GAME_ID } = {}) {
  return {
    settings: {
      gameMode: { discovered: { [GAME_ID]: { path: gamePath } } },
      [GAME_ID]: {},
    },
    persistent: {
      profiles: { profile1: { gameId: profileGameId, modState } },
      mods: { [GAME_ID]: mods },
    },
  };
}

function makeApi(state, notifications = []) {
  return {
    notifications,
    store: {
      getState: () => state,
      dispatch: (action) => {
        if (action.type !== SET_UNIMAP_PRUNED) return;
        state.settings[GAME_ID] = {
          ...state.settings[GAME_ID],
          [SETTING_UNIMAP_PRUNED]: action.payload,
        };
      },
    },
    sendNotification: (notification) => notifications.push(notification),
  };
}

// ---------------------------------------------------------------------------
// XML parsing
// ---------------------------------------------------------------------------

test('parseMapBookXml finds the highest page number', () => {
  const xml = [
    '<UniMap>',
    ' <MapBook>',
    '  <Map Page="1">',
    '   <Texture>Default.dds</Texture>',
    '  </Map>',
    '  <Map Page="2">',
    '   <Texture>Military.dds</Texture>',
    '  </Map>',
    ' </MapBook>',
    '</UniMap>',
  ].join('\n');
  assert.equal(unimap.parseMapBookXml(xml), 2);
});

test('parseMapBookXml handles single page', () => {
  const xml = '<UniMap><MapBook><Map Page="1"/></MapBook></UniMap>';
  assert.equal(unimap.parseMapBookXml(xml), 1);
});

test('parseMapBookXml returns 0 for no pages', () => {
  const xml = '<UniMap><MapBook><Other/></MapBook></UniMap>';
  assert.equal(unimap.parseMapBookXml(xml), 0);
});

test('parseMapBookXml handles different quote styles', () => {
  const xml = '<Map Page=\'3\' /><Map Page="4" />';
  assert.equal(unimap.parseMapBookXml(xml), 4);
});

test('parseMapBookXml handles self-closing and open-close tags', () => {
  const xml = '<Map Page="1"></Map><Map Page="2"/>';
  assert.equal(unimap.parseMapBookXml(xml), 2);
});

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

test('normalizeMapBookName strips path, extension and normalizes', () => {
  assert.equal(unimap.normalizeMapBookName('UniMap_MapBooks\\Example.xml'), 'example');
  assert.equal(unimap.normalizeMapBookName('Example.xml'), 'example');
  assert.equal(unimap.normalizeMapBookName('EXAMPLE.XML'), 'example');
  assert.equal(unimap.normalizeMapBookName('My Map Book.xml'), 'mymapbook');
});

// ---------------------------------------------------------------------------
// Reading the config
// ---------------------------------------------------------------------------

test('extractMapBookEntries reads the books of the MapBooks element', () => {
  const entries = unimap.extractMapBookEntries(SHIPPED_CONFIG);
  assert.deepEqual(entries, [
    { bookNumber: 1, fileName: 'UniMap_MapBooks\\MapBookSample.xml' },
  ]);
});

test('extractMapPagesEntries reads the page counts', () => {
  const entries = unimap.extractMapPagesEntries(SHIPPED_CONFIG);
  assert.deepEqual(entries, [{ bookNumber: 1, pages: 2 }]);
});

test('the Pitt books are a list of their own and are not read as books', () => {
  // <MapBookPitt> and <MapPagesPitt> belong to <MapBooksPitt>.
  const books = unimap.extractMapBookEntries(SHIPPED_CONFIG);
  assert.equal(books.length, 1);
  assert.ok(!books.some((entry) => entry.fileName.includes('Pitt')));

  const pittBooks = unimap.extractMapBookEntries(SHIPPED_CONFIG, 'pitt');
  assert.equal(pittBooks.length, 1);
  assert.equal(pittBooks[0].bookNumber, 1);
  assert.equal(unimap.normalizeMapBookName(pittBooks[0].fileName), 'mapbookpittsample');
  assert.deepEqual(unimap.extractMapPagesEntries(SHIPPED_CONFIG, 'pitt'),
    [{ bookNumber: 1, pages: 1 }]);
});

test('sectionOf tells The Pitt maps apart by their file name', () => {
  assert.equal(unimap.sectionOf('MyPittMap.xml'), 'pitt');
  assert.equal(unimap.sectionOf('pitt-underground.xml'), 'pitt');
  assert.equal(unimap.sectionOf('MyMap.xml'), 'regular');
});

test('the settings MapBook element is not read as a book', () => {
  // <Settings> has a <MapBook> of its own for the key bindings, with no Book number.
  assert.equal(unimap.extractMapBookEntries(REAL_SHAPE_CONFIG).length, 1);
  assert.equal(unimap.extractMapBookEntries(REAL_SHAPE_CONFIG, 'pitt').length, 1);

  const removed = unimap.removeUnimapEntries(REAL_SHAPE_CONFIG, [{ name: 'Missing.xml' }]);
  assert.equal(removed.content, REAL_SHAPE_CONFIG);
});

test('a config with LF line endings and a Settings block keeps both', () => {
  const result = unimap.addUnimapEntries(REAL_SHAPE_CONFIG, [
    { name: 'MyMap.xml', pages: 3 },
    { name: 'MyPittMap.xml', pages: 2 },
  ]);

  assert.equal(result.addedBooks.length, 2);
  assert.ok(result.content.includes('\n  <MapBook Book="2">'), 'the entry keeps LF');
  assert.ok(result.content.includes('\n  <MapBookPitt Book="2">'),
    'the Pitt entry keeps LF');

  const settings = REAL_SHAPE_CONFIG.slice(REAL_SHAPE_CONFIG.indexOf(' <Settings>'));
  assert.ok(result.content.endsWith(settings), 'the settings block is unchanged');
});

test('extractMapBookEntries returns empty for a file without a MapBooks element', () => {
  const config = '<?xml version="1.0" encoding="UTF-8"?>\n<UniMap>\n</UniMap>\n';
  assert.deepEqual(unimap.extractMapBookEntries(config), []);
  assert.deepEqual(unimap.extractMapPagesEntries(config), []);
});

// ---------------------------------------------------------------------------
// Editing the file
// ---------------------------------------------------------------------------

test('addUnimapEntries adds a missing map book', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 3 }]);

  assert.equal(result.addedBooks.length, 1);
  assert.equal(result.addedBooks[0].fileName, 'UniMap_MapBooks\\MyMap.xml');
  assert.equal(result.addedBooks[0].bookNumber, 2);
  assert.equal(result.addedPages[0].pages, 3);

  assert.ok(result.content.includes(
    '<MapBook Book="2">UniMap_MapBooks\\MyMap.xml</MapBook><MapPages Book="2">3</MapPages>'));
});

test('addUnimapEntries puts the new book inside the MapBooks element', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 3 }]);

  const books = result.content.slice(result.content.indexOf('<MapBooks>'));
  const booksEnd = books.indexOf('</MapBooks>');
  assert.ok(books.indexOf('MyMap.xml') < booksEnd,
    'the new book has to be inside <MapBooks>');
  assert.ok(result.content.includes('</UniMap>'), 'the rest of the file stays');
});

test('addUnimapEntries keeps the indentation of the books around it', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 3 }]);

  assert.ok(result.content.includes(
    '\r\n  <MapBook Book="2">UniMap_MapBooks\\MyMap.xml</MapBook>'
    + '<MapPages Book="2">3</MapPages>\r\n'));
});

test('addUnimapEntries leaves the rest of the file alone', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 3 }]);

  // Everything but the new line is the file that was there.
  const before = SHIPPED_CONFIG.replace(/\r\n$/, '');
  const after = result.content.replace(/\r\n$/, '').split('\r\n');
  const added = after.filter((line) => !before.includes(line));
  assert.equal(added.length, 1);
  assert.ok(added[0].includes('MyMap.xml'));
});

test('addUnimapEntries puts a Pitt book in the MapBooksPitt element', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyPittMap.xml', pages: 2 }]);

  assert.equal(result.addedBooks.length, 1);
  // The Pitt list has its own numbers, and its sample already holds 1.
  assert.equal(result.addedBooks[0].bookNumber, 2);
  assert.ok(result.content.includes('<MapBookPitt Book="2">'), 'the Pitt element is used');

  const pitt = result.content.slice(result.content.indexOf('<MapBooksPitt>'));
  const pittEnd = pitt.indexOf('</MapBooksPitt>');
  assert.ok(pitt.indexOf('MyPittMap.xml') > 0 && pitt.indexOf('MyPittMap.xml') < pittEnd,
    'the book has to be inside <MapBooksPitt>');

  const books = result.content.slice(result.content.indexOf('<MapBooks>'),
    result.content.indexOf('</MapBooks>'));
  assert.ok(!books.includes('MyPittMap.xml'), 'the book is not in <MapBooks>');
});

test('addUnimapEntries keeps other books in the MapBooks element', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [
    { name: 'MyMap.xml', pages: 3 },
    { name: 'MyPittMap.xml', pages: 2 },
  ]);

  assert.equal(result.addedBooks.length, 2);
  // Each list numbers its books on its own.
  assert.ok(result.content.includes('<MapBook Book="2">'));
  assert.ok(result.content.includes('<MapBookPitt Book="2">'));
  assert.ok(result.content.includes('MyMap.xml</MapBook>'));
  assert.ok(result.content.includes('MyPittMap.xml</MapBookPitt>'));
});

test('addUnimapEntries leaves a Pitt book out when the file has no MapBooksPitt list', () => {
  const config = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<UniMap>',
    ' <MapBooks>',
    ' </MapBooks>',
    '</UniMap>',
  ].join('\n');
  const result = unimap.addUnimapEntries(config, [{ name: 'MyPittMap.xml', pages: 4 }]);

  // UniMap's own file ships the list. An element UniMap did not write is not
  // something the extension can assume it accepts.
  assert.equal(result.addedBooks.length, 0);
  assert.equal(result.content, config);
});

test('addUnimapEntries writes a changed page count into a listed book', () => {
  const once = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 2 }]);
  const twice = unimap.addUnimapEntries(once.content, [{ name: 'MyMap.xml', pages: 5 }]);

  assert.equal(twice.addedBooks.length, 0);
  assert.equal(twice.updatedBooks.length, 1);

  const lines = twice.content.split('\r\n').filter((line) => line.includes('MyMap.xml'));
  assert.equal(lines.length, 1, 'the entry is not added twice');
  assert.ok(lines[0].includes('<MapPages Book="2">5</MapPages>'), 'the new count is written');
});

test('addUnimapEntries writes a changed page count into a listed Pitt book', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG,
    [{ name: 'MapBookPittSample.xml', pages: 3 }]);

  assert.equal(result.addedBooks.length, 0);
  assert.ok(result.content.includes('<MapPagesPitt Book="1">3</MapPagesPitt>'));
});

test('addUnimapEntries leaves a page count alone when it did not change', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MapBookSample.xml', pages: 2 }]);

  assert.equal(result.updatedBooks.length, 0);
  assert.equal(result.content, SHIPPED_CONFIG);
});

test('addUnimapEntries does not duplicate the shipped sample', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MapBookSample.xml', pages: 2 }]);

  assert.equal(result.addedBooks.length, 0);
  assert.equal(result.content, SHIPPED_CONFIG);
});

test('addUnimapEntries does not duplicate a book it already listed', () => {
  const once = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 3 }]);
  const twice = unimap.addUnimapEntries(once.content, [{ name: 'MyMap.xml', pages: 3 }]);

  assert.equal(twice.addedBooks.length, 0);
  assert.equal(twice.content, once.content);
});

test('addUnimapEntries takes the next free book number', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 1 }]);

  // The sample holds number 1, so the new book is number 2.
  assert.equal(result.addedBooks[0].bookNumber, 2);
});

test('addUnimapEntries leaves a book without a known page count out', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'MyMap.xml', pages: 0 }]);

  assert.equal(result.addedBooks.length, 0);
  assert.equal(result.content, SHIPPED_CONFIG);
});

test('addUnimapEntries does nothing when the file has no MapBooks element', () => {
  const config = '<?xml version="1.0" encoding="UTF-8"?>\n<UniMap>\n</UniMap>\n';
  const result = unimap.addUnimapEntries(config, [{ name: 'MyMap.xml', pages: 1 }]);

  assert.equal(result.addedBooks.length, 0);
  assert.equal(result.content, config);
});

test('addUnimapEntries escapes the XML text of a book name', () => {
  const result = unimap.addUnimapEntries(SHIPPED_CONFIG, [{ name: 'A & B <Tag>.xml', pages: 2 }]);

  assert.equal(result.addedBooks.length, 1);
  assert.ok(result.content.includes('UniMap_MapBooks\\A &amp; B &lt;Tag&gt;.xml'),
    'the book name is XML-escaped');
});

test('removeUnimapEntries drops page counts no remaining book claims', () => {
  const config = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<UniMap>',
    ' <MapBooks>',
    '  <MapBook>UniMap_MapBooks\\Orphan.xml</MapBook><MapPages Book="1">3</MapPages>',
    ' </MapBooks>',
    '</UniMap>',
  ].join('\r\n');
  const result = unimap.removeUnimapEntries(config, [{ name: 'Orphan.xml' }]);

  assert.equal(result.removedBooks.length, 1);
  assert.equal(result.removedPages.length, 1);
  assert.ok(!result.content.includes('MapPages'), 'the orphan page count goes with it');
});

test('removeUnimapEntries removes the book and its page count', () => {
  const result = unimap.removeUnimapEntries(SHIPPED_CONFIG, [{ name: 'MapBookSample.xml' }]);

  assert.equal(result.removedBooks.length, 1);
  assert.equal(result.removedBooks[0].fileName, 'UniMap_MapBooks\\MapBookSample.xml');
  assert.equal(result.removedPages.length, 1);
  assert.ok(!result.content.includes('MapBookSample.xml'));
  assert.ok(!result.content.includes('<MapPages Book="1">'));
});

test('removeUnimapEntries leaves the rest of the file alone', () => {
  const result = unimap.removeUnimapEntries(SHIPPED_CONFIG, [{ name: 'MapBookSample.xml' }]);

  assert.ok(result.content.includes('<UniMapVersion>1.3</UniMapVersion>'));
  assert.ok(result.content.includes('<MapBookPitt Book="1">'), 'The Pitt list stays');
  assert.ok(result.content.includes('<DispMapBookName>yes</DispMapBookName>'));
});

test('removeUnimapEntries removes a Pitt book from MapBooksPitt', () => {
  const result = unimap.removeUnimapEntries(SHIPPED_CONFIG, [{ name: 'MapBookPittSample.xml' }]);

  assert.equal(result.removedBooks.length, 1);
  assert.equal(result.removedPages.length, 1);
  assert.ok(!result.content.includes('MapBookPittSample.xml'));
  assert.ok(!result.content.includes('<MapPagesPitt Book="1">'));
  assert.ok(result.content.includes('<MapBook Book="1">'), 'the regular sample stays');
});

test('removeUnimapEntries leaves an absent entry and the file alone', () => {
  const result = unimap.removeUnimapEntries(SHIPPED_CONFIG, [{ name: 'Missing.xml' }]);

  assert.equal(result.removedBooks.length, 0);
  assert.equal(result.content, SHIPPED_CONFIG);
});

test('reconcileUnimapEntries adds enabled mods and drops uninstalled ones', () => {
  const result = unimap.reconcileUnimapEntries(SHIPPED_CONFIG,
    [{ name: 'MyMap.xml', pages: 3 }], [{ name: 'MapBookSample.xml' }]);

  assert.equal(result.added.length, 1);
  assert.equal(result.added[0].fileName, 'UniMap_MapBooks\\MyMap.xml');
  assert.equal(result.removed.length, 1);
  assert.equal(result.removed[0].fileName, 'UniMap_MapBooks\\MapBookSample.xml');
  assert.ok(result.content.includes('MyMap.xml'));
  assert.ok(!result.content.includes('MapBookSample.xml'));
});

test('reconcileUnimapEntries moves a Pitt book out of the MapBooks element', () => {
  const wrongList = SHIPPED_CONFIG.replace(' </MapBooks>',
    '  <MapBook Book="2">UniMap_MapBooks/MyPittMap.xml</MapBook>'
      + '<MapPages Book="2">3</MapPages>\r\n </MapBooks>');

  const result = unimap.reconcileUnimapEntries(wrongList,
    [{ name: 'MyPittMap.xml', pages: 3 }], []);

  assert.equal(result.added.length, 1, 'the book was not in its own list yet');
  assert.equal(result.moved.length, 1);
  assert.equal(result.removed.length, 0);
  const books = result.content.slice(result.content.indexOf('<MapBooks>'),
    result.content.indexOf('</MapBooks>'));
  assert.ok(!books.includes('MyPittMap.xml'), 'no copy is left in <MapBooks>');
  assert.ok(result.content.slice(result.content.indexOf('<MapBooksPitt>'))
    .includes('MyPittMap.xml'), 'the book is in <MapBooksPitt>');
});

test('moving a Pitt book keeps the number it has in its own list', () => {
  const wrongList = SHIPPED_CONFIG
    .replace(' </MapBooks>',
      '  <MapBook Book="2">UniMap_MapBooks/OtherPitt.xml</MapBook>'
        + '<MapPages Book="2">1</MapPages>\r\n </MapBooks>')
    .replace(' </MapBooksPitt>',
      '  <MapBookPitt Book="2">UniMap_MapBooks/OtherPitt.xml</MapBookPitt>'
        + '<MapPagesPitt Book="2">1</MapPagesPitt>\r\n </MapBooksPitt>');

  const result = unimap.reconcileUnimapEntries(wrongList, [
    { name: 'MapBookPittSample.xml', pages: 1 },
    { name: 'OtherPitt.xml', pages: 1 },
  ], []);

  assert.equal(result.added.length, 0, 'the book does not need a new entry');
  assert.equal(result.moved.length, 1);
  const pitt = result.content.slice(result.content.indexOf('<MapBooksPitt>'),
    result.content.indexOf('</MapBooksPitt>'));
  assert.ok(pitt.includes('<MapBookPitt Book="2">'), 'its number did not change');
  assert.ok(!pitt.includes('Book="3"'), 'no entry was added at the end');
});

test('a Pitt book stays where it is when the file has no MapBooksPitt list', () => {
  const noPittList = SHIPPED_CONFIG.replace(/ <MapBooksPitt>\r\n[\s\S]*?<\/MapBooksPitt>\r\n/, '')
    .replace(' </MapBooks>',
      '  <MapBook Book="2">UniMap_MapBooks/MyPittMap.xml</MapBook>'
        + '<MapPages Book="2">3</MapPages>\r\n </MapBooks>');

  const result = unimap.reconcileUnimapEntries(noPittList,
    [{ name: 'MyPittMap.xml', pages: 3 }], []);

  // Removing it would lose the book: there is nowhere to move it to.
  assert.equal(result.moved.length, 0);
  assert.ok(result.content.includes('MyPittMap.xml'));
});

test('reconcileUnimapEntries keeps a pruned name a reinstalled mod needs again', () => {
  const result = unimap.reconcileUnimapEntries(SHIPPED_CONFIG,
    [{ name: 'MapBookSample.xml', pages: 2 }], [{ name: 'MapBookSample.xml' }]);

  assert.equal(result.added.length, 0);
  assert.equal(result.removed.length, 0);
  assert.ok(result.content.includes('MapBookSample.xml'));
});

test('a config written with Unix line endings keeps them', () => {
  const config = SHIPPED_CONFIG.replace(/\r\n/g, '\n');
  const result = unimap.addUnimapEntries(config, [{ name: 'MyMap.xml', pages: 3 }]);

  assert.ok(result.content.includes('\n  <MapBook Book="2">'));
  assert.ok(!result.content.includes('\r\n'));
});

test('a config with a byte order mark keeps it', () => {
  const config = '\uFEFF' + SHIPPED_CONFIG;
  const result = unimap.addUnimapEntries(config, [{ name: 'MyMap.xml', pages: 3 }]);

  assert.ok(result.content.startsWith('\uFEFF'));
});

// ---------------------------------------------------------------------------
// Against a real Data/UniMapConfig.xml
// ---------------------------------------------------------------------------

test('update adds the map book entries of enabled mods', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 3 }]) },
    modState: { mapmod: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  const content = readConfig();
  assert.ok(content.includes(
    '<MapBook Book="2">UniMap_MapBooks\\MyMap.xml</MapBook><MapPages Book="2">3</MapPages>'));
  assert.ok(content.includes('<MapBook Book="1">'), 'the shipped sample stays');
});

test('update adds a Pitt map book to the MapBooksPitt element', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { pittmod: modWithBooks([{ name: 'AshHeapPittMap.xml', pages: 4 }]) },
    modState: { pittmod: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  const content = readConfig();
  assert.ok(content.includes('<MapBookPitt Book="2">'));
  assert.ok(content.includes('AshHeapPittMap.xml'));
  assert.ok(!content.slice(content.indexOf('<MapBooks>'), content.indexOf('</MapBooks>'))
    .includes('AshHeapPittMap.xml'));
});

test('update refreshes the page count of a book whose mod changed', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  await unimap.updateUnimapConfig(makeApi(state));
  assert.ok(readConfig().includes('<MapPages Book="2">2</MapPages>'));

  state.persistent.mods[GAME_ID].mapmod = modWithBooks([{ name: 'MyMap.xml', pages: 6 }]);
  await unimap.updateUnimapConfig(makeApi(state));

  const content = readConfig();
  assert.ok(content.includes('<MapPages Book="2">6</MapPages>'));
  assert.equal(content.split('\r\n').filter((line) => line.includes('MyMap.xml')).length, 1);
});

test('update does not duplicate an entry that is already listed', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MapBookSample.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  assert.equal(readConfig(), SHIPPED_CONFIG);
});

test('update removes the entry of a disabled mod and leaves unknown entries alone', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 1 }]) },
    modState: { mapmod: { enabled: false }, ghost: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  // MyMap is installed but disabled, so it is not deployed; the sample belongs to
  // no installed mod and is left alone.
  const content = readConfig();
  assert.ok(!content.includes('MyMap.xml'));
  assert.ok(content.includes('MapBookSample.xml'));
});

test('update leaves a book without a known page count out', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 0 }]) },
    modState: { mapmod: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  // A book with an unknown page count is not listed: the game would cycle a
  // number of pages the book does not have.
  assert.equal(readConfig(), SHIPPED_CONFIG);
});

test('update never creates a missing UniMapConfig.xml', async () => {
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 1 }]) },
    modState: { mapmod: { enabled: true } },
  });

  await unimap.updateUnimapConfig(makeApi(state));

  assert.equal(nodeFs.existsSync(UNIMAP_CONFIG_PATH()), false);
});

test('update ignores profiles of other games', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 1 }]) },
    modState: { mapmod: { enabled: true } },
    profileGameId: 'skyrimse',
  });

  await unimap.updateUnimapConfig(makeApi(state));

  assert.equal(readConfig(), SHIPPED_CONFIG);
});

test('uninstall removes the entry, and a later deployment cannot bring it back', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MapBookSample.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const api = makeApi(state);

  // Vortex emits will-remove-mods while the mod record still exists.
  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['mapmod'], {});
  assert.deepEqual(unimap.getPrunedUnimapEntries(state),
    [{ name: 'MapBookSample.xml', pages: 2 }]);

  // The mod is gone afterwards, so the next refresh drops its entry.
  delete state.persistent.mods[GAME_ID].mapmod;
  delete state.persistent.profiles.profile1.modState.mapmod;
  await unimap.updateUnimapConfig(api);
  let content = readConfig();
  assert.ok(!content.includes('MapBookSample.xml'));

  // A deployment copies UniMap's own UniMapConfig.xml back into place.
  writeConfig(SHIPPED_CONFIG);
  await unimap.updateUnimapConfig(api);
  content = readConfig();
  assert.ok(!content.includes('MapBookSample.xml'));
});

test('a replaced mod (update or reinstall) is not pruned', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MapBookSample.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const api = makeApi(state);

  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['mapmod'], { willBeReplaced: true });

  assert.deepEqual(unimap.getPrunedUnimapEntries(state), []);
});

test('reinstalling the mod adds its entry back', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MapBookSample.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const api = makeApi(state);

  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['mapmod'], {});
  delete state.persistent.mods[GAME_ID].mapmod;
  delete state.persistent.profiles.profile1.modState.mapmod;
  await unimap.updateUnimapConfig(api);
  assert.ok(!readConfig().includes('MapBookSample.xml'));

  state.persistent.mods[GAME_ID].mapmod = modWithBooks([{ name: 'MapBookSample.xml', pages: 2 }]);
  state.persistent.profiles.profile1.modState.mapmod = { enabled: true };
  await unimap.updateUnimapConfig(api);

  assert.ok(readConfig().includes('MapBookSample.xml'));
});

test('an entry another enabled mod needs is not removed', async () => {
  writeConfig(SHIPPED_CONFIG);
  const state = makeState({
    mods: {
      oldVersion: modWithBooks([{ name: 'MapBookSample.xml', pages: 2 }]),
      newVersion: modWithBooks([{ name: 'MapBookSample.xml', pages: 2 }]),
    },
    modState: { oldVersion: { enabled: true }, newVersion: { enabled: true } },
  });
  const api = makeApi(state);

  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['oldVersion'], {});
  delete state.persistent.mods[GAME_ID].oldVersion;
  delete state.persistent.profiles.profile1.modState.oldVersion;
  await unimap.updateUnimapConfig(api);

  assert.ok(readConfig().includes('MapBookSample.xml'));
});

test('capture ignores other games and unknown mods', async () => {
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MapBookSample.xml', pages: 2 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const api = makeApi(state);

  unimap.captureUnimapEntriesForRemoval(api, 'skyrimse', ['mapmod'], {});
  unimap.captureUnimapEntriesForRemoval(api, GAME_ID, ['missing'], {});

  assert.deepEqual(unimap.getPrunedUnimapEntries(state), []);
});

test('an unreadable UniMapConfig.xml is reported as an error notification', async () => {
  // A directory at the config path is a read error the user can act on.
  nodeFs.mkdirSync(UNIMAP_CONFIG_PATH());
  const state = makeState({
    mods: { mapmod: modWithBooks([{ name: 'MyMap.xml', pages: 1 }]) },
    modState: { mapmod: { enabled: true } },
  });
  const notifications = [];

  await unimap.updateUnimapConfig(makeApi(state, notifications));

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'error');
  assert.equal(notifications[0].id, 'fallout76-unimap-read-error');
});

// ---------------------------------------------------------------------------
// The installer records what an archive provides
// ---------------------------------------------------------------------------

function installState() {
  return {
    settings: {
      [GAME_ID]: {},
      gameMode: { discovered: { [GAME_ID]: { path: gamePath } } },
    },
    persistent: { mods: { [GAME_ID]: {} }, downloads: { files: {} } },
  };
}

test('an install records the UniMap books its archive provides', async () => {
  const extractPath = path.join(gamePath, 'extract');
  const booksDir = path.join(extractPath, 'UniMap_MapBooks');
  nodeFs.mkdirSync(booksDir, { recursive: true });
  nodeFs.writeFileSync(path.join(booksDir, 'MyMap.xml'),
    '<UniMap><MapBook><Map Page="1"/><Map Page="2"/><Map Page="3"/></MapBook></UniMap>');

  const api = makeApi(installState());

  const result = await installAndRegisterArchives(['UniMap_MapBooks/MyMap.xml'], extractPath,
    GAME_ID, undefined, undefined, false, 'C:/downloads/MyMap.7z', undefined, api);

  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  const bookAttr = attributes.find((a) => a.key === 'unimapbooks');
  assert.ok(bookAttr, 'unimapbooks attribute should be recorded');
  assert.equal(bookAttr.value.length, 1);
  assert.equal(bookAttr.value[0].name, 'MyMap.xml');
  assert.equal(bookAttr.value[0].pages, 3);
});

test('an install records UniMap books shipped as loose files in the mod archive', async () => {
  const extractPath = path.join(gamePath, 'extract');
  const booksDir = path.join(extractPath, 'UniMap_MapBooks');
  nodeFs.mkdirSync(booksDir, { recursive: true });
  nodeFs.writeFileSync(path.join(booksDir, 'MyMap.xml'), '<UniMap><MapBook><Map Page="1"/></MapBook></UniMap>');
  nodeFs.writeFileSync(path.join(booksDir, 'OtherMap.xml'), '<UniMap><MapBook><Map Page="5"/></MapBook></UniMap>');

  const api = makeApi(installState());

  const result = await installAndRegisterArchives(
    ['UniMap_MapBooks/MyMap.xml', 'UniMap_MapBooks/OtherMap.xml'], extractPath,
    GAME_ID, undefined, undefined, false, 'C:/downloads/MapPack.zip', undefined, api);

  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  const bookAttr = attributes.find((a) => a.key === 'unimapbooks');
  assert.ok(bookAttr, 'unimapbooks attribute should be recorded');
  assert.equal(bookAttr.value.length, 2);
  const names = bookAttr.value.map((b) => b.name).sort();
  assert.deepEqual(names, ['MyMap.xml', 'OtherMap.xml']);
});

test('an install reads a book the archive shipped under a Data folder', async () => {
  const extractPath = path.join(gamePath, 'extract');
  const booksDir = path.join(extractPath, 'Data', 'UniMap_MapBooks');
  nodeFs.mkdirSync(booksDir, { recursive: true });
  nodeFs.writeFileSync(path.join(booksDir, 'MyMap.xml'), '<UniMap><MapBook><Map Page="4"/></MapBook></UniMap>');

  const api = makeApi(installState());

  const result = await installAndRegisterArchives(['Data/UniMap_MapBooks/MyMap.xml'], extractPath,
    GAME_ID, undefined, undefined, false, 'C:/downloads/MyMap.7z', undefined, api);

  const attributes = result.instructions.filter((i) => i.type === 'attribute');
  const bookAttr = attributes.find((a) => a.key === 'unimapbooks');
  assert.ok(bookAttr, 'unimapbooks attribute should be recorded');
  assert.equal(bookAttr.value[0].name, 'MyMap.xml');
  assert.equal(bookAttr.value[0].pages, 4);

  // The book still deploys into Data/UniMap_MapBooks/.
  const copy = result.instructions.find((i) => i.type === 'copy');
  assert.equal(copy.destination.replace(/\\/g, '/'), 'UniMap_MapBooks/MyMap.xml');
});

test('a DLL mod in the game folder records no UniMap books', async () => {
  const extractPath = path.join(gamePath, 'extract');
  nodeFs.mkdirSync(extractPath, { recursive: true });
  nodeFs.writeFileSync(path.join(extractPath, 'dxgi.dll'), 'dll-bytes');
  const booksDir = path.join(extractPath, 'UniMap_MapBooks');
  nodeFs.mkdirSync(booksDir, { recursive: true });
  nodeFs.writeFileSync(path.join(booksDir, 'MyMap.xml'), '<UniMap><MapBook><Map Page="1"/></MapBook></UniMap>');

  const api = makeApi(installState());

  const result = await installAndRegisterArchives(['dxgi.dll', 'UniMap_MapBooks/MyMap.xml'],
    extractPath, GAME_ID, undefined, undefined, false, 'C:/downloads/DLL.7z', undefined, api);

  // The game only loads archives from Data/, and this mod deploys next to the exe.
  const keys = result.instructions
    .filter((instruction) => instruction.type === 'attribute')
    .map((instruction) => instruction.key);
  assert.deepEqual(keys, ['rootDlls']);
});
