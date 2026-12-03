'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

// The parser stub must be in place before lib/custom-ini.js is required, because
// that module builds its parser instance at load time. `read`/`write` are then
// driven by the mutable state below so each test can choose its INI contents.
let existingList = 'Manual.ba2,A.ba2';
let parseError = null;
const writes = [];

const stub = install({
  'vortex-parse-ini': {
    default: class {
      async read() {
        if (parseError) throw parseError;
        return {
          data: {
            Archive: { sResourceArchive2List: existingList },
            General: { sLanguage: 'en' },
          },
        };
      }

      async write(_file, ini) {
        writes.push(ini);
      }
    },
    WinapiFormat: class {},
  },
});

const {
  computeArchiveList,
  getBA2Mods,
  updateArchiveList,
  getChangedProfile,
} = require(path.join(__dirname, '..', 'lib', 'custom-ini.js'));

test.after(() => stub.restore());

test.beforeEach(() => {
  existingList = 'Manual.ba2,A.ba2';
  parseError = null;
  writes.length = 0;
});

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

function archiveListOf(ini) {
  return ini.data.Archive.sResourceArchive2List;
}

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
  const { api } = makeApi();
  await updateArchiveList(profile, api);

  assert.equal(writes.length, 1);
  assert.equal(archiveListOf(writes[0]), 'A.ba2,A2.ba2');
  // Round-tripping must not drop unrelated INI content.
  assert.deepEqual(writes[0].data.General, { sLanguage: 'en' });
});

test('updateArchiveList keeps manual entries when the toggle is off', async () => {
  const { api } = makeApi({ removeDisabled: false });
  await updateArchiveList(profile, api);

  assert.equal(archiveListOf(writes[0]), 'A.ba2,A2.ba2,Manual.ba2');
});

test('updateArchiveList does nothing when the game was never discovered', async () => {
  existingList = 'Manual.ba2';
  // null, not undefined: a destructuring default would replace undefined.
  const { api } = makeApi({ gamePath: null });
  await updateArchiveList(profile, api);

  assert.deepEqual(writes, []);
});

test('updateArchiveList reports an unparsable INI instead of throwing', async () => {
  parseError = Object.assign(new Error('bad encoding'), { code: 'EINVAL' });
  const { api, notifications } = makeApi();

  await updateArchiveList(profile, api);

  assert.deepEqual(writes, []);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'error');
  assert.match(notifications[0].message, /EINVAL - bad encoding/);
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
