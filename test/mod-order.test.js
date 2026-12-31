'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const {
  DEFAULT_MOD_ORDER,
  parseModOrder,
  applyArchiveOrder,
  matchesArchiveName,
  ensureModOrderFile,
} = require(path.join(__dirname, '..', 'lib', 'mod-order.js'));

test.after(() => stub.restore());

test('migrates an existing custom order once, preserving edits and line endings', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fo76-order-'));
  const dir = path.join(root, 'My Games', 'Fallout 76');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'mod-order.txt');
  const previous = stub.modules['vortex-api'].util.getVortexPath;
  stub.modules['vortex-api'].util.getVortexPath = () => root;
  try {
    fs.writeFileSync(file, '\ufeff# custom\r\nMyMod.ba2\r\nHUDModLoader.ba2\r\nChatMod.ba2\r\n');
    await ensureModOrderFile();
    const migrated = fs.readFileSync(file, 'utf8');
    assert.ok(migrated.startsWith('\ufeff# custom\r\nMyMod.ba2\r\n'));
    assert.deepEqual(parseModOrder(migrated.replace(/^\ufeff/, '')), [
      'MyMod.ba2', 'BetterInventory-UO.ba2', 'InventOmaticPipboy-UO.ba2',
      'ImprovedPipboyStats.ba2', 'CampSwapLock.ba2', 'BuffsMeter.ba2',
      'HUDModLoader.ba2', 'ChatMod.ba2',
    ]);
    const edited = migrated.replace('BuffsMeter.ba2\r\n', '');
    fs.writeFileSync(file, edited);
    await ensureModOrderFile();
    assert.equal(fs.readFileSync(file, 'utf8'), edited);
  } finally {
    stub.modules['vortex-api'].util.getVortexPath = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('migration preserves existing entries without duplicating them or normalizing mixed newlines', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fo76-order-'));
  const dir = path.join(root, 'My Games', 'Fallout 76');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'mod-order.txt');
  const previous = stub.modules['vortex-api'].util.getVortexPath;
  stub.modules['vortex-api'].util.getVortexPath = () => root;
  try {
    fs.writeFileSync(file, '# custom\r\nbetterinventory-uo.BA2\nOther.ba2\rHUDModLoader.ba2');
    await ensureModOrderFile();
    const migrated = fs.readFileSync(file, 'utf8');
    assert.ok(migrated.startsWith('# custom\r\nbetterinventory-uo.BA2\nOther.ba2\r'));
    const entries = parseModOrder(migrated);
    assert.equal(entries.filter((name) => name.toLowerCase() === 'betterinventory-uo.ba2').length, 1);
    assert.ok(entries.indexOf('BuffsMeter.ba2') < entries.indexOf('HUDModLoader.ba2'));
  } finally {
    stub.modules['vortex-api'].util.getVortexPath = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('parseModOrder keeps the order and ignores blanks and comments', () => {
  const text = [
    '# header',
    'HUDModLoader.ba2',
    '',
    '; semicolon comment',
    '  ChatMod.ba2  ',
    '',
  ].join('\r\n');

  assert.deepEqual(parseModOrder(text), ['HUDModLoader.ba2', 'ChatMod.ba2']);
});

test('parseModOrder tolerates empty or missing content', () => {
  assert.deepEqual(parseModOrder(''), []);
  assert.deepEqual(parseModOrder(undefined), []);
});

test('parseModOrder tolerates any line ending, not only the ones a file editor writes', () => {
  assert.deepEqual(parseModOrder('A\r\nB\rC\n'), ['A', 'B', 'C']);
});

test('mod-order names match case-insensitively, with or without separators', () => {
  assert.equal(matchesArchiveName('chatmod.ba2', 'ChatMod'), true);
  // A bare name matches the archive wherever its folder put it.
  assert.equal(matchesArchiveName('TextChat/ChatMod.ba2', 'ChatMod'), true);
  assert.equal(matchesArchiveName('mods/chatmod.BA2', 'CHATMOD'), true);
  // A folder-qualified name is a full path, so the folders have to agree.
  assert.equal(matchesArchiveName('One/Mod.ba2', 'Two/Mod.ba2'), false);
  assert.equal(matchesArchiveName('TextChat/ChatMod.ba2', 'TextChat/ChatMods.ba2'), false,
    'different names do not match');
});

test('the shipped order file ends with ChatMod after HUDModLoader', () => {
  // Text Chat asks for ChatMod.ba2 to be last, HUDModLoader to be last otherwise
  // (nexusmods.com/fallout76/mods/3144), so this order is the point of the file.
  assert.deepEqual(parseModOrder(DEFAULT_MOD_ORDER), [
    'BetterInventory-UO.ba2',
    'InventOmaticPipboy-UO.ba2',
    'ImprovedPipboyStats.ba2',
    'CampSwapLock.ba2',
    'BuffsMeter.ba2',
    'HUDModLoader.ba2',
    'ChatMod.ba2',
  ]);
});

test('applyArchiveOrder moves the listed archives to the end, in file order', () => {
  assert.deepEqual(
    applyArchiveOrder(['A.ba2', 'ChatMod.ba2', 'HUDModLoader.ba2'], ['HUDModLoader.ba2', 'ChatMod.ba2']),
    ['A.ba2', 'HUDModLoader.ba2', 'ChatMod.ba2']);
});

test('applyArchiveOrder matches names regardless of case and keeps the list spelling', () => {
  assert.deepEqual(
    applyArchiveOrder(['a.ba2', 'hudmodloader.BA2'], ['HUDModLoader.ba2']),
    ['a.ba2', 'hudmodloader.BA2']);
});

test('applyArchiveOrder ignores archives no mod provides', () => {
  // The order file names HUDModLoader whether or not it is installed.
  assert.deepEqual(applyArchiveOrder(['A.ba2'], ['HUDModLoader.ba2']), ['A.ba2']);
});

test('applyArchiveOrder does not duplicate an archive listed twice', () => {
  assert.deepEqual(
    applyArchiveOrder(['A.ba2', 'ChatMod.ba2'], ['ChatMod.ba2', 'chatmod.ba2']),
    ['A.ba2', 'ChatMod.ba2']);
});

test('a name from mod-order.txt also matches an archive in a subfolder of Data', () => {
  // The list holds `Mods\ChatMod.ba2` (the mod keeps it in a subfolder), the order
  // file names it the way the archive appears in Data.
  assert.deepEqual(
    applyArchiveOrder(['Mods\\ChatMod.ba2', 'A.ba2'], ['ChatMod.ba2']),
    ['A.ba2', 'Mods\\ChatMod.ba2']);
});

test('a path in mod-order.txt matches only that archive', () => {
  assert.deepEqual(
    applyArchiveOrder(['One\\Mod.ba2', 'A.ba2', 'Two\\Mod.ba2'], ['One\\Mod.ba2']),
    ['A.ba2', 'Two\\Mod.ba2', 'One\\Mod.ba2']);
});

test('applyArchiveOrder is a no-op without a priority list', () => {
  const archives = ['B.ba2', 'A.ba2'];
  assert.deepEqual(applyArchiveOrder(archives, []), archives);
  assert.deepEqual(applyArchiveOrder(archives, undefined), archives);
  // and it does not mutate its input
  assert.deepEqual(archives, ['B.ba2', 'A.ba2']);
});
