'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const nodeFsPromises = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

// The parser stub stands in for vortex-parse-ini, which is not installed here, and
// round-trips through the real file so the module's read/backup/rename sequence is
// exercised rather than mocked away.
//
// `parserDelayMs` makes it deliberately slow, and `inFlight` counts calls that are
// inside read or write right now: a rewrite that is not serialized overlaps another
// one, which shows up as inFlight > 1.
let parseError = null;
let writeError = null;
let parserDelayMs = 0;
let inFlight = 0;
let maxInFlight = 0;
const reads = [];
const writes = [];
const writeTargets = [];
// What each parsed file looked like when it was read, so write can send deltas the
// way IniFile.changes() does instead of re-sending everything.
const baselines = new WeakMap();

async function enterParser() {
  inFlight += 1;
  maxInFlight = Math.max(maxInFlight, inFlight);
  if (parserDelayMs) await new Promise((resolve) => setTimeout(resolve, parserDelayMs));
}

const stub = install({
  'vortex-parse-ini': {
    default: class {
      async read(file) {
        await enterParser();
        try {
          if (parseError) throw parseError;
          let current;
          try {
            current = await nodeFsPromises.readFile(file);
          } catch (err) {
            return { data: {} };
          }
          // Byte-oriented like the native code page: latin1 round-trips every byte.
          const ini = parseIni(stripBom(current).toString('latin1'));
          baselines.set(ini, JSON.parse(JSON.stringify(ini.data)));
          reads.push(ini);
          return ini;
        } finally {
          inFlight -= 1;
        }
      }

      async write(file, ini) {
        await enterParser();
        try {
          if (writeError) throw writeError;

          // Models WinapiFormat, which writes through WritePrivateProfileString: it
          // applies only the given keys to the file at this path and keeps that
          // file's encoding and BOM. A file it has to create gets the system
          // encoding instead, and holds only those keys.
          let current = null;
          try {
            current = await nodeFsPromises.readFile(file);
          } catch (err) {
            current = null;
          }

          // WritePrivateProfileString only gets the changed keys, so a file the stub
          // has to create holds nothing else.
          const before = baselines.get(ini);
          const body = setKeys(
            current === null ? '' : stripBom(current).toString('latin1'),
            before === undefined ? ini.data : changesSince(before, ini.data));
          await nodeFsPromises.writeFile(file, Buffer.concat([
            current === null ? Buffer.alloc(0) : bomOf(current),
            Buffer.from(body, 'latin1'),
          ]));
          writeTargets.push(file);
          writes.push(ini);
        } finally {
          inFlight -= 1;
        }
      }
    },
    WinapiFormat: class {},
  },
});

const {
  DEFAULT_CUSTOM_INI,
  ensureCustomINI,
  computeArchiveList,
  getBA2Mods,
  updateArchiveList,
  shortenArchiveList,
  cleanupArchiveLinks,
  getChangedProfile,
} = require(path.join(__dirname, '..', 'lib', 'custom-ini.js'));

test.after(() => stub.restore());

let tempRoot;

test.beforeEach(() => {
  tempRoot = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-ini-'));
  // iniDirectory() is resolved per call, so this redirects the module under test.
  stub.modules['vortex-api'].util.getVortexPath = () => tempRoot;
  parseError = null;
  writeError = null;
  parserDelayMs = 0;
  inFlight = 0;
  maxInFlight = 0;
  reads.length = 0;
  writes.length = 0;
  writeTargets.length = 0;
});

test.afterEach(() => {
  nodeFs.rmSync(tempRoot, { recursive: true, force: true });
});

function iniPath() {
  return path.join(tempRoot, 'My Games', 'Fallout 76', 'Fallout76Custom.ini');
}

function gamePassIniPath() {
  return path.join(tempRoot, 'My Games', 'Fallout 76', 'Project76Custom.ini');
}

function orderPath() {
  return path.join(tempRoot, 'My Games', 'Fallout 76', 'mod-order.txt');
}

// The game folder the stub's discovered path points at, where short links would be
// created next to the archives.
// The game folder the stub's discovered path points at, where short links would be
// created next to the archives.
function gamePathFor(...archives) {
  const game = path.join(tempRoot, 'Games', 'Fallout76');
  nodeFs.mkdirSync(path.join(game, 'Data'), { recursive: true });
  for (const archive of archives) {
    // Archives live in Data/ in a real install; shortening links them there.
    nodeFs.writeFileSync(path.join(game, 'Data', archive), 'archive');
  }
  return game;
}

// The stub has to speak the real format, not JSON: the module creates the INI as
// plain text, so a JSON-only fake cannot read a file it just created.
function parseIni(text) {
  const data = {};
  let section;

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(';')) continue;

    const header = /^\[(.+)\]$/.exec(trimmed);
    if (header) {
      section = header[1];
      data[section] = data[section] || {};
      continue;
    }

    const equals = trimmed.indexOf('=');
    if (equals === -1 || section === undefined) continue;
    data[section][trimmed.slice(0, equals)] = trimmed.slice(equals + 1);
  }

  return { data };
}

const UTF8_BOM = Buffer.from([0xEF, 0xBB, 0xBF]);

function bomOf(buffer) {
  return buffer.subarray(0, 3).equals(UTF8_BOM) ? UTF8_BOM : Buffer.alloc(0);
}

function stripBom(buffer) {
  return bomOf(buffer).length > 0 ? buffer.subarray(3) : buffer;
}

function changesSince(before, after) {
  const changed = {};

  for (const sectionName of Object.keys(after)) {
    for (const key of Object.keys(after[sectionName])) {
      const previous = before[sectionName] === undefined ? undefined : before[sectionName][key];
      if (previous !== after[sectionName][key]) {
        changed[sectionName] = changed[sectionName] || {};
        changed[sectionName][key] = after[sectionName][key];
      }
    }
  }

  return changed;
}

// What WritePrivateProfileString does to a file: set these keys, leave every other
// line (comments, unrelated sections) where it is.
function setKeys(text, data) {
  const lines = text.split(/\r?\n/);
  const lower = (line) => line.trim().toLowerCase();

  for (const sectionName of Object.keys(data)) {
    const values = data[sectionName];
    const header = `[${sectionName.toLowerCase()}]`;
    let at = lines.findIndex((line) => lower(line) === header);

    if (at === -1) {
      lines.push(`[${sectionName}]`);
      at = lines.length - 1;
    }

    let stop = lines.findIndex((line, index) => index > at && lower(line).startsWith('['));
    if (stop === -1) stop = lines.length;

    for (const key of Object.keys(values)) {
      const prefix = `${key.toLowerCase()}=`;
      const existing = lines.findIndex((line, index) =>
        index > at && index < stop && lower(line).startsWith(prefix));

      if (existing === -1) {
        lines.splice(stop, 0, `${key}=${values[key]}`);
        stop += 1;
      } else {
        lines[existing] = `${key}=${values[key]}`;
      }
    }
  }

  return lines.join('\r\n');
}

function formatIni(ini) {
  return Object.keys(ini.data)
    .map((section) => [
      `[${section}]`,
      ...Object.keys(ini.data[section]).map((key) => `${key}=${ini.data[section][key]}`),
    ].join('\n'))
    .join('\n') + '\n';
}

function seedIni(data) {
  nodeFs.mkdirSync(path.dirname(iniPath()), { recursive: true });
  nodeFs.writeFileSync(iniPath(), formatIni({ data }));
}

function readIni() {
  return parseIni(nodeFs.readFileSync(iniPath(), 'utf8'));
}

// A mod that ships archives, a mod with no archives at all, a disabled mod, and the
// two mods whose archives mod-order.txt exists for.
const MODS = {
  a: { id: 'a', attributes: { ba2archives: ['A.ba2', 'A2.ba2'] } },
  b: { id: 'b', attributes: { ba2archives: ['B.ba2'] } },
  loose: { id: 'loose', attributes: { fileList: ['readme.txt'] } },
  hud: { id: 'hud', attributes: { ba2archives: ['HUDModLoader.ba2'] } },
  chat: { id: 'chat', attributes: { ba2archives: ['ChatMod.ba2'] } },
};

const hudProfile = {
  gameId: 'fallout76',
  modState: { a: { enabled: true }, hud: { enabled: true }, chat: { enabled: true } },
};

function makeApi({
  removeDisabled = true,
  shortenArchives = true,
  mods = MODS,
  gamePath = 'C:/Games/Fallout76',
} = {}) {
  const notifications = [];
  return {
    notifications,
    api: {
      store: {
        getState: () => ({
          settings: {
            fallout76: { removeDisabledArchives: removeDisabled, shortenArchiveList: shortenArchives },
            gameMode: { discovered: { fallout76: { path: gamePath } } },
          },
          persistent: { mods: { fallout76: mods } },
        }),
      },
      sendNotification: (notification) => notifications.push(notification),
    },
  };
}

const profile = {
  gameId: 'fallout76',
  modState: { a: { enabled: true }, b: { enabled: false }, loose: { enabled: true } },
};

function seedDefaultIni() {
  seedIni({
    Archive: { sResourceArchive2List: 'Manual.ba2,A.ba2' },
    General: { sLanguage: 'en' },
  });
}

test('ensureCustomINI creates the INI with the archive defaults', async () => {
  const ready = await ensureCustomINI(makeApi().api);

  assert.equal(ready, true);
  assert.equal(nodeFs.readFileSync(iniPath(), 'utf8'), DEFAULT_CUSTOM_INI);
  // ASCII only: identical bytes whether the game reads ANSI or UTF-8.
  assert.match(DEFAULT_CUSTOM_INI, /^[\x00-\x7F]*$/);
});

test('ensureCustomINI uses Project76Custom.ini for a Game Pass executable', async () => {
  const gamePath = path.join(tempRoot, 'GamePass');
  nodeFs.mkdirSync(gamePath, { recursive: true });
  nodeFs.writeFileSync(path.join(gamePath, 'Project76_GamePass.exe'), '');

  const api = makeApi({ gamePath }).api;
  assert.equal(await ensureCustomINI(api), true);
  assert.equal(nodeFs.readFileSync(gamePassIniPath(), 'utf8'), DEFAULT_CUSTOM_INI);
  assert.equal(nodeFs.existsSync(iniPath()), false);

  await updateArchiveList(profile, api);
  assert.equal(parseIni(nodeFs.readFileSync(gamePassIniPath(), 'utf8'))
    .data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2');
  assert.equal(nodeFs.existsSync(`${gamePassIniPath()}.bak`), true);
});

test('ensureCustomINI leaves an existing INI untouched', async () => {
  seedDefaultIni();
  const before = nodeFs.readFileSync(iniPath(), 'utf8');

  assert.equal(await ensureCustomINI(makeApi().api), true);
  assert.equal(nodeFs.readFileSync(iniPath(), 'utf8'), before);
});

test('ensureCustomINI reports a folder it cannot create', async () => {
  const blocker = path.join(tempRoot, 'blocker');
  nodeFs.writeFileSync(blocker, '');
  stub.modules['vortex-api'].util.getVortexPath = () => path.join(blocker, 'nested');
  const { api, notifications } = makeApi();

  assert.equal(await ensureCustomINI(api), false);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, 'fallout76-ini-folder-error');
});

test('strict mode keeps only archives of enabled mods, dropping manual entries', () => {
  assert.deepEqual(
    computeArchiveList({ existing: 'Manual.ba2,A.ba2', enabled: ['A.ba2', 'A2.ba2'], disabled: [], removeDisabled: true }),
    ['A.ba2', 'A2.ba2']);
});

test('permissive mode keeps manual entries and adds enabled archives', () => {
  assert.deepEqual(
    computeArchiveList({ existing: 'Manual.ba2,A.ba2', enabled: ['A.ba2', 'A2.ba2'], disabled: ['B.ba2'], removeDisabled: false }),
    ['A.ba2', 'A2.ba2', 'Manual.ba2']);
});

test('permissive mode still removes archives contributed by disabled mods', () => {
  assert.deepEqual(
    computeArchiveList({ existing: 'B.ba2,Manual.ba2', enabled: ['A.ba2'], disabled: ['B.ba2'], removeDisabled: false }),
    ['A.ba2', 'Manual.ba2']);
});

test('archive names are compared without case, so a duplicate is kept once', () => {
  // The enabled archive and a preserved manual entry spelling the same file differ
  // only in case: one of them has to go.
  assert.deepEqual(
    computeArchiveList({ existing: 'ChatMod.ba2,Manual.ba2', enabled: ['chatmod.ba2'], disabled: [], removeDisabled: false }),
    ['chatmod.ba2', 'Manual.ba2']);
});

test('strict mode drops a manual entry the enabled mods already list', () => {
  assert.deepEqual(
    computeArchiveList({ existing: 'ChatMod.ba2,Manual.ba2', enabled: ['ChatMod.ba2'], disabled: [], removeDisabled: true }),
    ['ChatMod.ba2']);
});

test('mod-order.txt puts HUDModLoader before ChatMod at the end of the list', async () => {
  seedDefaultIni();
  await updateArchiveList(hudProfile, makeApi().api);

  // Sorted, they would be A.ba2, A2.ba2, ChatMod.ba2, HUDModLoader.ba2; the order
  // file moves both to the end and ChatMod to the very last slot.
  assert.equal(readIni().data.Archive.sResourceArchive2List,
    'A.ba2,A2.ba2,HUDModLoader.ba2,ChatMod.ba2');
});

test('the default mod-order.txt is created next to the INI', async () => {
  await ensureCustomINI(makeApi().api);

  const text = nodeFs.readFileSync(orderPath(), 'utf8');
  assert.match(text, /HUDModLoader\.ba2\r?\nChatMod\.ba2/);
});

test('editing mod-order.txt changes what loads last', async () => {
  seedDefaultIni();
  // Two entries in an order the name sort would not produce, one of them in the
  // wrong case: the file decides, and the list keeps the archive's own spelling.
  nodeFs.writeFileSync(orderPath(), '# these two last, in this order\nchatmod.ba2\nA.ba2\n');

  await updateArchiveList(hudProfile, makeApi().api);

  assert.equal(readIni().data.Archive.sResourceArchive2List,
    'A2.ba2,HUDModLoader.ba2,ChatMod.ba2,A.ba2');
});

test('an unreadable mod-order.txt only costs the order, not the rewrite', async () => {
  seedDefaultIni();
  // A directory where the file should be: reading it fails with something other
  // than ENOENT.
  nodeFs.mkdirSync(orderPath());

  await updateArchiveList(hudProfile, makeApi().api);

  assert.equal(readIni().data.Archive.sResourceArchive2List,
    'A.ba2,A2.ba2,ChatMod.ba2,HUDModLoader.ba2');
});

test('archive order is stable regardless of the order mods are given in', () => {
  const forward = computeArchiveList({
    existing: '', enabled: ['b.ba2', 'A.ba2'], disabled: [], removeDisabled: true,
  });
  const backward = computeArchiveList({
    existing: '', enabled: ['A.ba2', 'b.ba2'], disabled: [], removeDisabled: true,
  });

  assert.deepEqual(forward, ['A.ba2', 'b.ba2']);
  assert.deepEqual(backward, forward);
});

test('getBA2Mods keeps archives of accepted mods only, skipping empty and uninstalled ones', () => {
  const state = { persistent: { mods: { fallout76: MODS } } };
  // `loose` is enabled but ships no archives; `ghost` only exists in the profile.
  const withGhost = {
    gameId: 'fallout76',
    modState: { a: { enabled: true }, b: { enabled: false }, loose: { enabled: true }, ghost: { enabled: true } },
  };

  const archives = getBA2Mods(
    { profile: withGhost, state, gameId: 'fallout76' },
    (_profile, modId) => withGhost.modState[modId].enabled);

  assert.deepEqual(archives, ['A.ba2', 'A2.ba2']);
});

test('getBA2Mods tolerates a profile with no modState', () => {
  assert.deepEqual(
    getBA2Mods({ profile: { gameId: 'fallout76' }, state: {}, gameId: 'fallout76' }, () => true),
    []);
});

test('updateArchiveList writes enabled archives and leaves other sections alone', async () => {
  seedDefaultIni();
  await updateArchiveList(profile, makeApi().api);

  const written = readIni();
  assert.equal(written.data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2');
  assert.deepEqual(written.data.General, { sLanguage: 'en' });
});

test('updateArchiveList keeps manual entries when the toggle is off', async () => {
  seedDefaultIni();
  await updateArchiveList(profile, makeApi({ removeDisabled: false }).api);

  assert.equal(readIni().data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2,Manual.ba2');
});

test('updateArchiveList writes through a temporary file and leaves none behind', async () => {
  seedDefaultIni();
  await updateArchiveList(profile, makeApi().api);

  assert.equal(writeTargets.length, 1);
  assert.match(writeTargets[0], /\.tmp$/);
  assert.equal(nodeFs.existsSync(`${iniPath()}.tmp`), false);
});

test('an update keeps the original BOM and byte encoding', async () => {
  // A hand-edited INI: UTF-8 BOM plus a Latin-1 "é" (0xE9), the byte a Windows code
  // page editor writes. Both must survive, or the game reads a different file than
  // the one the user saved.
  const text = '[Archive]\r\nsResourceArchive2List=Manual.ba2\r\nNote=caf\u00e9\r\n';
  nodeFs.mkdirSync(path.dirname(iniPath()), { recursive: true });
  nodeFs.writeFileSync(iniPath(), Buffer.concat([
    Buffer.from([0xEF, 0xBB, 0xBF]),
    Buffer.from(text, 'latin1'),
  ]));

  await updateArchiveList(profile, makeApi().api);

  const written = nodeFs.readFileSync(iniPath());
  assert.deepEqual([...written.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'the BOM must survive');
  assert.equal(written.includes(0xE9), true, 'the 0xE9 byte must not be re-encoded');
  assert.match(written.toString('latin1'), /sResourceArchive2List=A\.ba2,A2\.ba2\r\n/);
});

test('an update keeps keys the parser did not change', async () => {
  // The parser only applies the keys it was told about, so anything else has to come
  // from the file the write started with. Writing a fresh temp file would drop it.
  nodeFs.mkdirSync(path.dirname(iniPath()), { recursive: true });
  nodeFs.writeFileSync(iniPath(), [
    '; hand-written header',
    '[Archive]',
    'sResourceArchive2List=Manual.ba2',
    '',
    '[General]',
    'sLanguage=de',
    '',
  ].join('\r\n'));

  await updateArchiveList(profile, makeApi().api);

  const text = nodeFs.readFileSync(iniPath(), 'utf8');
  assert.match(text, /sLanguage=de/);
  assert.match(text, /sResourceArchive2List=A\.ba2,A2\.ba2/);
});

test('updateArchiveList keeps a one-time backup of the original INI', async () => {
  seedDefaultIni();
  const original = nodeFs.readFileSync(iniPath(), 'utf8');
  await updateArchiveList(profile, makeApi().api);

  // Pretend the user edited the INI afterwards: the backup must still be the
  // pre-extension file, not the newest version we saw.
  const edited = readIni();
  edited.data.Archive.sResourceArchive2List = 'Edited.ba2';
  nodeFs.writeFileSync(iniPath(), JSON.stringify(edited));
  await updateArchiveList(profile, makeApi().api);

  assert.equal(nodeFs.readFileSync(`${iniPath()}.bak`, 'utf8'), original);
  assert.equal(readIni().data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2');
});

test('updateArchiveList updates an archive key spelled with different casing', async () => {
  seedIni({ Archive: { sResourceArchive2list: 'Manual.ba2' } });
  await updateArchiveList(profile, makeApi().api);

  const archiveSection = readIni().data.Archive;
  assert.deepEqual(Object.keys(archiveSection), ['sResourceArchive2list']);
  assert.equal(archiveSection.sResourceArchive2list, 'A.ba2,A2.ba2');
});

test('updateArchiveList creates the INI when a rewrite arrives first', async () => {
  // A deployment can fire before gamemode-activated created the file, and the rewrite
  // edits an existing file rather than creating one.
  await updateArchiveList(profile, makeApi().api);

  assert.equal(readIni().data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2');
  assert.equal(readIni().data.Archive.bInvalidateOlderFiles, '1');
});

test('updateArchiveList does nothing when the game was never discovered', async () => {
  seedDefaultIni();
  const before = nodeFs.readFileSync(iniPath(), 'utf8');

  // null, not undefined: a destructuring default would replace undefined.
  await updateArchiveList(profile, makeApi({ gamePath: null }).api);

  assert.equal(nodeFs.readFileSync(iniPath(), 'utf8'), before);
});

test('updateArchiveList reports an unparsable INI instead of throwing', async () => {
  seedDefaultIni();
  const before = nodeFs.readFileSync(iniPath(), 'utf8');
  parseError = Object.assign(new Error('bad encoding'), { code: 'EINVAL' });
  const { api, notifications } = makeApi();

  await updateArchiveList(profile, api);

  assert.equal(nodeFs.readFileSync(iniPath(), 'utf8'), before);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /EINVAL - bad encoding/);
});

test('a failed write leaves the original INI intact', async () => {
  seedDefaultIni();
  const before = nodeFs.readFileSync(iniPath(), 'utf8');
  writeError = new Error('disk full');
  const { api, notifications } = makeApi();

  await updateArchiveList(profile, api);

  assert.equal(nodeFs.readFileSync(iniPath(), 'utf8'), before);
  assert.equal(nodeFs.existsSync(`${iniPath()}.tmp`), false);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, 'fallout76-ini-write-error');
});

test('overlapping updates are serialized, and each reads the previous write', async () => {
  seedDefaultIni();
  parserDelayMs = 25;

  // did-deploy, profile-did-change and gamemode-activated all end up here and can
  // fire in the same tick. The strict pass drops the hand-written entry; the
  // permissive pass runs second and must not find it again in a stale read.
  await Promise.all([
    updateArchiveList(profile, makeApi().api),
    updateArchiveList(profile, makeApi({ removeDisabled: false }).api),
  ]);

  assert.equal(maxInFlight, 1, 'one rewrite must not overlap another read or write');
  assert.equal(writes.length, 1, 'both rewrites compute the same list, so only one writes');
  assert.deepEqual(reads[1], writes[0], 'the second rewrite must read the first rewrite\'s output');
  assert.equal(readIni().data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2');
});

test('creating the INI shares the queue, so rewrites never see a missing file', async () => {
  // gamemode-activated creates the file and then rewrites it; a deployment could
  // arrive between the two.
  parserDelayMs = 10;
  const { api } = makeApi();

  await Promise.all([
    ensureCustomINI(api),
    updateArchiveList(profile, api),
    updateArchiveList(profile, api),
  ]);

  assert.equal(maxInFlight, 1);
  assert.equal(readIni().data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2');
});

test('getChangedProfile returns the profile that changed and nothing when nothing did', () => {
  const before = { id: 'p1', modState: {} };
  const after = { id: 'p1', modState: { m1: { enabled: false } } };

  // Vortex recreates a profile object when it changes, so identity is the signal.
  assert.equal(getChangedProfile({ p1: before }, { p1: after }), after);
  assert.equal(getChangedProfile({ p1: before }, { p1: before }), undefined);
  assert.equal(getChangedProfile(undefined, { p1: after }), undefined);
  assert.equal(getChangedProfile({ p1: before }, { p1: undefined }), undefined);
});

test('getChangedProfile sees a profile that only exists in the new snapshot', () => {
  // A profile that was just created or switched to has no earlier snapshot.
  const current = { fo76: { id: 'p2', gameId: 'fallout76', modState: {} } };

  assert.deepEqual(getChangedProfile({}, current, 'fallout76'), current.fo76);
});

test('getChangedProfile ignores profiles of other games', () => {
  const current = { skyr: { id: 'skyr', gameId: 'skyrim', modState: {} } };

  assert.equal(getChangedProfile({}, current, 'fallout76'), undefined);
});

// Builds a profile, mod records and a game folder for a list of archives, so the
// shortening paths can be exercised with real files. Returns the api plus the
// profile and game folder it used.
function apiForArchives(archives, options = {}) {
  const game = gamePathFor(...archives);
  const mods = {};
  const modState = {};
  archives.forEach((name, index) => {
    const modId = `mod${index}`;
    mods[modId] = { id: modId, attributes: { ba2archives: [name] } };
    modState[modId] = { enabled: true };
  });
  const { api, notifications } = makeApi({ ...options, mods });
  return {
    game,
    mods,
    modState,
    profile: { gameId: 'fallout76', modState },
    api: {
      store: { getState: () => api.store.getState() },
      sendNotification: (notification) => notifications.push(notification),
    },
    notifications,
  };
}

test('a short archive list is left alone, even when shortening is on', async () => {
  const { api, notifications, game, profile } = apiForArchives(['A.ba2', 'A2.ba2']);
  seedDefaultIni();

  await updateArchiveList(profile, api);

  assert.equal(readIni().data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2');
  assert.equal(notifications.length, 0, 'no warning for a list that fits');
  assert.deepEqual(nodeFs.readdirSync(game).filter((name) => name.endsWith('.ba2')), [],
    'no short links are created');
  assert.equal(nodeFs.existsSync(path.join(game, 'vortex_archive_links.json')), false);
});

test('a list longer than 255 characters is shortened, and the links stay for cleanup', async () => {
  const archives = Array.from({ length: 20 }, (_, index) =>
    `VeryLongArchiveNameForTest${index}_AndStillLong.ba2`);
  const game = gamePathFor(...archives);
  const { api, notifications, profile } = apiForArchives(archives, { gamePath: game });
  seedDefaultIni();

  await updateArchiveList(profile, api);

  const list = readIni().data.Archive.sResourceArchive2List;
  assert.ok(list.length <= 255, 'the list must fit');
  assert.deepEqual(list.split(',').slice(0, 3), ['0.ba2', '1.ba2', '2.ba2'],
    'the shortest names are used');

  const mapping = JSON.parse(nodeFs.readFileSync(path.join(game, 'Data', 'vortex_archive_links.json'), 'utf8'));
  assert.equal(Object.keys(mapping).length, archives.length);
  for (const original of archives) {
    const short = mapping[original];
    assert.ok(short, 'a link exists for ' + original);
    const originalStat = nodeFs.statSync(path.join(game, 'Data', original));
    const shortStat = nodeFs.statSync(path.join(game, 'Data', short));
    assert.equal(originalStat.ino, shortStat.ino, short + ' must be a hardlink to ' + original);
    assert.equal(shortStat.nlink, 2, short + ' must have one extra link');
  }

  const listed = new Set(list.split(','));
  for (const short of Object.values(mapping)) assert.ok(listed.has(short), short + ' is listed');
  assert.equal(notifications.length, 0, 'no warning while the list fits');
});


test('cleanupArchiveLinks removes links whose short name is no longer listed', async () => {
  const archives = Array.from({ length: 20 }, (_, index) =>
    `VeryLongArchiveNameForTest${index}_AndStillLong.ba2`);
  const game = gamePathFor(...archives);
  const longList = archives.join(',');
  await shortenArchiveList(game, longList);

  const mapping = JSON.parse(nodeFs.readFileSync(path.join(game, 'Data', 'vortex_archive_links.json'), 'utf8'));
  assert.equal(Object.keys(mapping).length, archives.length);

  // Drop the last two mods and rebuild the INI the way the app would: with
  // short names again, since those 18 archives are still over the limit.
  const remaining = archives.slice(0, 18);
  const remainingShort = await shortenArchiveList(game, remaining.join(','));
  await cleanupArchiveLinks(game, remainingShort);

  const cleaned = JSON.parse(nodeFs.readFileSync(path.join(game, 'Data', 'vortex_archive_links.json'), 'utf8'));
  assert.equal(Object.keys(cleaned).length, remaining.length);
  for (const original of remaining) assert.ok(cleaned[original], 'kept: ' + original);
  for (const original of archives.slice(18)) assert.ok(!cleaned[original], 'removed: ' + original);
  assert.ok(!nodeFs.existsSync(path.join(game, 'Data', 'i.ba2')), 'link for dropped mod removed');
  assert.ok(!nodeFs.existsSync(path.join(game, 'Data', 'j.ba2')), 'second dropped link removed');
  assert.ok(nodeFs.existsSync(path.join(game, 'Data', 'h.ba2')), 'kept link stays');
  assert.ok(nodeFs.existsSync(path.join(game, 'Data', '0.ba2')), 'first kept link stays');
});

test('cleanupArchiveLinks keeps links when every short name is still listed', async () => {
  const archives = Array.from({ length: 20 }, (_, index) =>
    `VeryLongArchiveNameForTest${index}_AndStillLong.ba2`);
  const game = gamePathFor(...archives);
  const longList = archives.join(',');
  await shortenArchiveList(game, longList);

  const mapping = JSON.parse(nodeFs.readFileSync(path.join(game, 'Data', 'vortex_archive_links.json'), 'utf8'));
  const shortened = await shortenArchiveList(game, longList);
  assert.equal(shortened, longList.split(',').map((name) => mapping[name] || name).join(','));
  assert.ok(Object.values(mapping).every((short) => shortened.includes(short)), 'all short names listed');

  await cleanupArchiveLinks(game, shortened);

  const cleaned = JSON.parse(nodeFs.readFileSync(path.join(game, 'Data', 'vortex_archive_links.json'), 'utf8'));
  assert.equal(Object.keys(cleaned).length, archives.length);
});

test('cleanupArchiveLinks drops every link when the list is back to the original names', async () => {
  const archives = Array.from({ length: 20 }, (_, index) =>
    `VeryLongArchiveNameForTest${index}_AndStillLong.ba2`);
  const game = gamePathFor(...archives);
  const longList = archives.join(',');
  await shortenArchiveList(game, longList);

  // Simulate the user disabling every mod and rebuilding: the INI holds the
  // original names again, so all short links are stale.
  await cleanupArchiveLinks(game, archives.join(','));

  assert.ok(!nodeFs.existsSync(path.join(game, 'Data', 'vortex_archive_links.json')),
    'mapping file removed when nothing is left');
  const left = nodeFs.readdirSync(path.join(game, 'Data'));
  assert.deepEqual(left.filter((name) => !archives.includes(name)), [],
    'no short links left');
});

test('a list that still exceeds 255 characters after shortening warns the user', async () => {
  const archives = Array.from({ length: 100 }, (_, index) =>
    `VeryLongArchiveNameForTest${index}.ba2`);
  const { api, notifications, profile } = apiForArchives(archives);
  seedDefaultIni();

  await updateArchiveList(profile, api);

  const list = readIni().data.Archive.sResourceArchive2List;
  assert.ok(list.length > 255, 'the list is still too long after shortening');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, 'fallout76-archive-list-too-long');
  assert.match(notifications[0].message, /exceeds 255 characters/);
});

test('with shortening off, an over-long list is left alone and the user is told', async () => {
  const archives = Array.from({ length: 100 }, (_, index) =>
    `VeryLongArchiveNameForTest${index}.ba2`);
  const { api, notifications, profile } = apiForArchives(archives, { shortenArchives: false });
  seedDefaultIni();

  await updateArchiveList(profile, api);

  // The list is sorted by name (mod-order.txt is absent in this test), so compare
  // the set of archives rather than their order.
  const list = readIni().data.Archive.sResourceArchive2List;
  assert.deepEqual(list.split(',').sort(), archives.slice().sort());
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, 'fallout76-archive-list-shortening-disabled');
  assert.match(notifications[0].message, /Enable "Shorten sResourceArchive2List/);
});

test('with shortening off and a short list, no warning is sent', async () => {
  const { api, notifications, profile } = apiForArchives(['A.ba2', 'A2.ba2'], { shortenArchives: false });
  seedDefaultIni();

  await updateArchiveList(profile, api);

  assert.equal(notifications.length, 0);
  assert.equal(readIni().data.Archive.sResourceArchive2List, 'A.ba2,A2.ba2');
});


test('shortening off removes links an earlier shortened run left behind', async () => {
  const archives = Array.from({ length: 20 }, (_, index) =>
    `VeryLongArchiveNameForTest${index}_AndStillLong.ba2`);
  const game = gamePathFor(...archives);
  const { api, notifications, profile } = apiForArchives(archives, { shortenArchives: false, gamePath: game });
  seedDefaultIni();
  // Simulate the state the extension left while shortening was on: links in Data
  // and a mapping file, while the INI now holds the original names.
  await shortenArchiveList(game, archives.join(','));

  await updateArchiveList(profile, api);

  assert.equal(readIni().data.Archive.sResourceArchive2List, archives.slice().sort().join(','));
  assert.deepEqual(nodeFs.readdirSync(path.join(game, 'Data'))
    .filter((name) => !archives.includes(name)), [],
    'stale short links are removed');
  assert.ok(!nodeFs.existsSync(path.join(game, 'Data', 'vortex_archive_links.json')),
    'mapping file is removed');

  const list = readIni().data.Archive.sResourceArchive2List;
  assert.ok(list.length > 255);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, 'fallout76-archive-list-shortening-disabled');
});

// Direct test of shortenArchiveList: given an over-long list, it must return
// short names and create hardlinks in Data/.
test('shortenArchiveList skips a short name that is already a real file', async () => {
  const archives = Array.from({ length: 10 }, (_, index) =>
    `ArchiveNameThatIsQuiteLongForThisTest${index}_AndStillLong.ba2`);
  const game = gamePathFor(...archives);
  // A mod already deployed a real file called '0.ba2' (same as our first short name).
  nodeFs.writeFileSync(path.join(game, 'Data', '0.ba2'), 'real mod content');
  const longList = archives.join(',');
  assert.ok(longList.length > 255, 'fixture is over 255');

  const short = await shortenArchiveList(game, longList);

  assert.ok(short.length <= 255, 'shortened list fits');
  // '0.ba2' was skipped, so first short name used is '1.ba2'
  assert.ok(short.includes('1.ba2'), 'next free short name is used');
  assert.ok(!short.split(',').includes('0.ba2'), 'taken name is not used');
  // The real 0.ba2 is untouched.
  assert.equal(nodeFs.readFileSync(path.join(game, 'Data', '0.ba2'), 'utf8'), 'real mod content');
});

test('shortenArchiveList shortens a long list and creates hardlinks', async () => {
  const archives = Array.from({ length: 20 }, (_, index) =>
    `ArchiveNameThatIsQuiteLongForThisTest${index}_AndStillLong.ba2`);
  const game = gamePathFor(...archives);
  const longList = archives.join(',');
  assert.ok(longList.length > 255, 'fixture is over 255');

  const short = await shortenArchiveList(game, longList);

  assert.ok(short.length <= 255, 'shortened list fits');
  assert.ok(short.includes('0.ba2'), 'uses short names');
});

test('shortenArchiveList gives a real mod archive its own short name if it collides', async () => {
  // A mod already deployed with archive '0.ba2' (same as our first short name).
  // It's an enabled mod, so it's in the entries we want to shorten.
  // Need list >255 chars: '0.ba2' (5) + comma (1) + longName + '.ba2'
  // So longName needs to be >249 chars. Use 250.
  const longName = 'A'.repeat(250) + '.ba2';
  const archives = ['0.ba2', longName];
  const game = gamePathFor(...archives);
  // '0.ba2' is the mod's real archive.
  nodeFs.writeFileSync(path.join(game, 'Data', '0.ba2'), 'mod archive');
  const longList = archives.join(',');
  assert.ok(longList.length > 255, 'fixture is over 255');

  const short = await shortenArchiveList(game, longList);

  assert.ok(short.length <= 255, 'shortened list fits');
  // The real '0.ba2' is NOT our hardlink - it's a mod archive. We should not try to
  // create a hardlink from 0.ba2 to 0.ba2. It stays as '0.ba2' in the list.
  // The long archive gets a short name like '1.ba2'.
  assert.ok(short.split(',').includes('0.ba2'), 'real short-named archive keeps its name');
  assert.ok(short.split(',').some(s => s !== '0.ba2' && s.endsWith('.ba2')), 'long archive gets short name');
  // The real 0.ba2 file is untouched.
  assert.equal(nodeFs.readFileSync(path.join(game, 'Data', '0.ba2'), 'utf8'), 'mod archive');
});

test('shortenArchiveList shortens a long list and creates hardlinks', async () => {
  const archives = Array.from({ length: 20 }, (_, index) =>
    `ArchiveNameThatIsQuiteLongForThisTest${index}_AndStillLong.ba2`);
  const game = gamePathFor(...archives);
  const longList = archives.join(',');
  assert.ok(longList.length > 255, 'fixture is over 255');

  const short = await shortenArchiveList(game, longList);

  assert.ok(short.length <= 255, 'shortened list fits');
  assert.ok(short.includes('0.ba2'), 'uses short names');
  const mapping = JSON.parse(nodeFs.readFileSync(path.join(game, 'Data', 'vortex_archive_links.json'), 'utf8'));
  assert.equal(Object.keys(mapping).length, archives.length);
  for (const original of archives) {
    const shortName = mapping[original];
    assert.ok(shortName, 'mapped: ' + original);
    const originalStat = nodeFs.statSync(path.join(game, 'Data', original));
    const shortStat = nodeFs.statSync(path.join(game, 'Data', shortName));
    assert.equal(originalStat.ino, shortStat.ino, shortName + ' is a hardlink to ' + original);
    assert.equal(shortStat.nlink, 2, shortName + ' has one extra link');
  }
});
