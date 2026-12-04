'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const { isAvailable, describeArchive, listEntries, inspectArchives } =
  require(path.join(__dirname, '..', 'lib', 'ba2.js'));
const { installAndRegisterArchives } = require(path.join(__dirname, '..', 'lib', 'installer.js'));
const { inputHash, OUTFILE, UPSTREAM_COMMIT } =
  require(path.join(__dirname, '..', 'scripts', 'build-vendor.js'));
test.after(() => stub.restore());

const repoRoot = path.join(__dirname, '..');

let tempRoot;

test.beforeEach(() => {
  tempRoot = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-ba2-'));
});

test.afterEach(() => {
  nodeFs.rmSync(tempRoot, { recursive: true, force: true });
});

/**
 * Writes a Fallout 76 style version 1 `GNRL` archive: the 24 byte `BTDX` header, one
 * 36 byte record per file, the stored payloads and the name table at the end.
 *
 * Payloads use `packedSize = 0`, which the format defines as "stored verbatim", so
 * the fixture needs no compressor and still exercises the real record parsing.
 */
function writeGnrlArchive(file, files) {
  const records = Buffer.alloc(files.length * 36);
  const payloads = [];

  let payloadOffset = 24 + files.length * 36;
  files.forEach((entry, index) => {
    const base = index * 36;
    const extension = path.extname(entry.path).slice(1, 5);

    records.writeUInt32LE(0, base); // name hash (unused for reading)
    records.write(extension.padEnd(4, '\0'), base + 4, 4, 'latin1');
    records.writeUInt32LE(0, base + 8); // directory hash
    records.writeUInt8(0, base + 12); // flags / data file index
    records.writeUInt8(1, base + 13); // chunk count
    records.writeUInt16LE(0x10, base + 14); // chunk header size
    records.writeBigUInt64LE(BigInt(payloadOffset), base + 16);
    records.writeUInt32LE(0, base + 24); // packed size: 0 = stored
    records.writeUInt32LE(entry.data.length, base + 28);
    records.writeUInt32LE(0xbaadf00d, base + 32); // align sentinel

    payloads.push(entry.data);
    payloadOffset += entry.data.length;
  });

  const nameTable = Buffer.concat(files.flatMap((entry) => {
    const name = Buffer.from(entry.path, 'utf8');
    const length = Buffer.alloc(2);
    length.writeUInt16LE(name.length, 0);
    return [length, name];
  }));

  const header = Buffer.alloc(24);
  header.write('BTDX', 0, 'latin1');
  header.writeUInt32LE(1, 4);
  header.write('GNRL', 8, 'latin1');
  header.writeUInt32LE(files.length, 12);
  header.writeBigUInt64LE(BigInt(payloadOffset), 16);

  nodeFs.writeFileSync(file, Buffer.concat([header, records, ...payloads, nameTable]));
  return file;
}

function fixture(name) {
  return writeGnrlArchive(path.join(tempRoot, name), [
    { path: 'interface/main.swf', data: Buffer.from('swf') },
    { path: 'meshes/architecture/house.nif', data: Buffer.from('nif-bytes') },
  ]);
}

test('the bundled BA2 reader ships with the extension', () => {
  assert.equal(isAvailable(), true);
});

test('describeArchive reports the header and the file count', () => {
  const described = describeArchive(fixture('mod - main.ba2'));

  assert.equal(described.ok, true);
  assert.equal(described.version, 1);
  assert.equal(described.kind, 'GNRL');
  assert.equal(described.entryCount, 2);
});

test('listEntries returns the paths stored in the name table', () => {
  const listed = listEntries(fixture('mod - main.ba2'));

  assert.equal(listed.ok, true);
  assert.deepEqual(listed.entries, ['interface/main.swf', 'meshes/architecture/house.nif']);
});

test('a file that is not a BA2 is reported instead of thrown', () => {
  const bogus = path.join(tempRoot, 'renamed.ba2');
  nodeFs.writeFileSync(bogus, Buffer.alloc(64, 0x41));

  const described = describeArchive(bogus);

  assert.equal(described.ok, false);
  assert.match(described.error, /not a BA2 archive/);
});

test('a truncated file is reported instead of thrown', () => {
  const short = path.join(tempRoot, 'short.ba2');
  nodeFs.writeFileSync(short, Buffer.from('BTDX'));

  const described = describeArchive(short);

  assert.equal(described.ok, false);
  assert.match(described.error, /too small/);
});

test('a missing archive is reported instead of thrown', () => {
  const described = describeArchive(path.join(tempRoot, 'gone.ba2'));

  assert.equal(described.ok, false);
  assert.equal(described.available, true);
});

test('inspectArchives reports every archive it is given', () => {
  const good = fixture('good.ba2');
  const bad = path.join(tempRoot, 'bad.ba2');
  nodeFs.writeFileSync(bad, Buffer.alloc(64, 0));

  const results = inspectArchives([
    { name: 'good.ba2', filePath: good },
    { name: 'bad.ba2', filePath: bad },
  ]);

  assert.equal(results.length, 2);
  assert.deepEqual(results.map((result) => [result.name, result.ok]), [
    ['good.ba2', true],
    ['bad.ba2', false],
  ]);
  assert.equal(results[0].entryCount, 2);
});

test('reading archives does not need any to be present', () => {
  assert.deepEqual(inspectArchives([]), []);
  assert.deepEqual(inspectArchives(undefined), []);
});

test('an unreadable .ba2 does not fail the install', async () => {
  const gamePath = path.join(tempRoot, 'game');
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });

  const extractPath = path.join(tempRoot, 'extract');
  nodeFs.mkdirSync(extractPath, { recursive: true });
  nodeFs.writeFileSync(path.join(extractPath, 'Broken.ba2'), Buffer.alloc(64, 0));

  const notifications = [];
  const api = {
    store: {
      getState: () => ({
        settings: {
          fallout76: {},
          gameMode: { discovered: { fallout76: { path: gamePath } } },
        },
        persistent: { mods: { fallout76: {} }, downloads: { files: {} } },
      }),
    },
    sendNotification: (notification) => notifications.push(notification),
  };

  const result = await installAndRegisterArchives(['Broken.ba2'], extractPath, 'fallout76',
    undefined, undefined, false, 'C:/downloads/Broken.7z', undefined, api);

  assert.deepEqual(result.instructions[0],
    { type: 'attribute', key: 'ba2archives', value: ['Broken.ba2'] });
  assert.deepEqual(result.instructions[1],
    { type: 'copy', source: 'Broken.ba2', destination: 'Broken.ba2' });

  // The install went through, but the user has to learn that the archive is dead.
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'warning');
  assert.match(notifications[0].message, /Broken\.ba2/);
});

test('one notification names the mod and every unreadable archive', async () => {
  const gamePath = path.join(tempRoot, 'game');
  const extractPath = path.join(tempRoot, 'extract-many');
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
  nodeFs.mkdirSync(extractPath, { recursive: true });
  nodeFs.writeFileSync(path.join(extractPath, 'One.ba2'), Buffer.alloc(64, 0));
  nodeFs.writeFileSync(path.join(extractPath, 'Two.ba2'), Buffer.alloc(32, 0));
  writeGnrlArchive(path.join(extractPath, 'Good.ba2'),
    [{ path: 'interface/main.swf', data: Buffer.from('swf') }]);

  const notifications = [];
  const state = {
    settings: {
      fallout76: {},
      gameMode: { discovered: { fallout76: { path: gamePath } } },
    },
    persistent: {
      mods: { fallout76: {} },
      // Where Vortex keeps the Nexus mod name for an archive being installed.
      downloads: { files: { 'archive-9': { modInfo: { name: 'Broken Mod' } } } },
    },
  };
  const api = {
    store: { getState: () => state },
    sendNotification: (notification) => notifications.push(notification),
  };

  await installAndRegisterArchives(['One.ba2', 'Two.ba2', 'Good.ba2'], extractPath,
    'fallout76', undefined, undefined, false, 'C:/downloads/Broken-9.7z',
    { archiveId: 'archive-9' }, api);

  assert.equal(notifications.length, 1, 'one notification per install, not per archive');
  assert.match(notifications[0].message, /^Broken Mod: One\.ba2, Two\.ba2\./);
  assert.doesNotMatch(notifications[0].message, /Good\.ba2/);
});

test('a readable archive raises no notification', async () => {
  const gamePath = path.join(tempRoot, 'game');
  const extractPath = path.join(tempRoot, 'extract-ok');
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
  nodeFs.mkdirSync(extractPath, { recursive: true });
  writeGnrlArchive(path.join(extractPath, 'Fine.ba2'),
    [{ path: 'interface/main.swf', data: Buffer.from('swf') }]);

  const notifications = [];
  const api = {
    store: {
      getState: () => ({
        settings: {
          fallout76: {},
          gameMode: { discovered: { fallout76: { path: gamePath } } },
        },
        persistent: { mods: { fallout76: {} }, downloads: { files: {} } },
      }),
    },
    sendNotification: (notification) => notifications.push(notification),
  };

  await installAndRegisterArchives(['Fine.ba2'], extractPath, 'fallout76',
    undefined, undefined, false, 'C:/downloads/Fine.7z', undefined, api);

  assert.deepEqual(notifications, []);
});

test('the committed bundle matches the vendored source', () => {
  const bundle = nodeFs.readFileSync(path.join(repoRoot, OUTFILE), 'utf8');

  assert.match(bundle.slice(0, 512), new RegExp(`commit ${UPSTREAM_COMMIT}`));
  const recorded = bundle.slice(0, 512).match(/inputs: ([0-9a-f]{64})/);
  assert.ok(recorded, 'the bundle records the hash of its inputs');
  assert.equal(recorded[1], inputHash(), 'run `npm run build:vendor` after changing vendored source');
});
