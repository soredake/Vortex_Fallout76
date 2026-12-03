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
let parseError = null;
let writeError = null;
let readDelayMs = 0;
let inFlightReads = 0;
let maxInFlightReads = 0;
const writeTargets = [];

const stub = install({
  'vortex-parse-ini': {
    default: class {
      async read(file) {
        inFlightReads += 1;
        maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
        try {
          if (readDelayMs) await new Promise((resolve) => setTimeout(resolve, readDelayMs));
          if (parseError) throw parseError;
          let raw;
          try {
            raw = await nodeFsPromises.readFile(file, 'utf8');
          } catch (err) {
            return { data: {} };
          }
          return JSON.parse(raw);
        } finally {
          inFlightReads -= 1;
        }
      }

      async write(file, ini) {
        if (writeError) throw writeError;
        await nodeFsPromises.writeFile(file, JSON.stringify(ini));
        writeTargets.push(file);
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
  readDelayMs = 0;
  inFlightReads = 0;
  maxInFlightReads = 0;
  writeTargets.length = 0;
});

test.afterEach(() => {
  nodeFs.rmSync(tempRoot, { recursive: true, force: true });
});

function iniPath() {
  return path.join(tempRoot, 'My Games', 'Fallout 76', 'Fallout76Custom.ini');
}

function seedIni(data) {
  nodeFs.mkdirSync(path.dirname(iniPath()), { recursive: true });
  nodeFs.writeFileSync(iniPath(), JSON.stringify({ data }));
}

function readIni() {
  return JSON.parse(nodeFs.readFileSync(iniPath(), 'utf8'));
}

// A mod that ships archives, a mod with no archives at all, and a disabled mod.
const MODS = {
  a: { id: 'a', attributes: { ba2archives: ['A.ba2', 'A2.ba2'] } },
  b: { id: 'b', attributes: { ba2archives: ['B.ba2'] } },
  loose: { id: 'loose', attributes: { fileList: ['readme.txt'] } },
};

function makeApi({ removeDisabled = true, gamePath = 'C:/Games/Fallout76' } = {}) {
  const notifications = [];
  return {
    notifications,
    api: {
      store: {
        getState: () => ({
          settings: {
            fallout76: { removeDisabledArchives: removeDisabled },
            gameMode: { discovered: { fallout76: { path: gamePath } } },
          },
          persistent: { mods: { fallout76: MODS } },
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

test('concurrent updates are serialized instead of interleaving', async () => {
  seedDefaultIni();
  readDelayMs = 50;
  const { api } = makeApi();

  await Promise.all([updateArchiveList(profile, api), updateArchiveList(profile, api)]);

  assert.equal(maxInFlightReads, 1, 'two rewrites must not read the same INI at once');
  assert.equal(writeTargets.length, 2);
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
