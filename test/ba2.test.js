'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');
const { writeGnrlArchive } = require('./helpers/ba2-fixture');

const stub = install();
const { isAvailable, describeArchive, listEntries, inspectArchives,
  BROKEN_MESSAGES, LIMIT_MESSAGES } =
  require(path.join(__dirname, '..', 'lib', 'ba2.js'));
const { installAndRegisterArchives } = require(path.join(__dirname, '..', 'lib', 'installer.js'));
const { inputHash, hashInputs, OUTFILE, UPSTREAM_COMMIT } =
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

/** Applies a change to an archive the helpers wrote, and returns its path. */
function patched(file, change) {
  const buffer = nodeFs.readFileSync(file);
  change(buffer);
  nodeFs.writeFileSync(file, buffer);
  return file;
}

/**
 * Writes a DX10 archive header and one texture record whose chunk header size is not
 * the 24 bytes this reader implements. The record is rejected before its chunk records
 * are read, so only the fixed 24 byte part has to be there.
 */
function writeDx10Archive(file) {
  const record = Buffer.alloc(24);
  record.write('dds\0', 4, 4, 'latin1');
  record.writeUInt8(1, 13); // chunk count
  record.writeUInt16LE(0x20, 14); // chunk header size: not implemented
  record.writeUInt16LE(4, 16); // height
  record.writeUInt16LE(4, 18); // width
  record.writeUInt8(1, 20); // mip count

  const header = Buffer.alloc(24);
  header.write('BTDX', 0, 'latin1');
  header.writeUInt32LE(1, 4);
  header.write('DX10', 8, 'latin1');
  header.writeUInt32LE(1, 12);
  header.writeBigUInt64LE(0n, 16); // no name table

  nodeFs.writeFileSync(file, Buffer.concat([header, record]));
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

test('listEntries reads an archive again only after it changed', () => {
  const file = path.join(tempRoot, 'cached.ba2');
  writeGnrlArchive(file, [{ path: 'interface/one.swf', data: Buffer.from('one') }]);
  assert.deepEqual(listEntries(file).entries, ['interface/one.swf']);

  // A deployment writes a new archive under the same name: the old name table must
  // not be answered from the cache.
  writeGnrlArchive(file, [{ path: 'interface/two.swf', data: Buffer.from('two-two') }]);
  assert.deepEqual(listEntries(file).entries, ['interface/two.swf']);

  nodeFs.rmSync(file);
  assert.equal(listEntries(file).ok, false, 'a missing archive is an error, not a hit');
});

test('a file that is not a BA2 is reported instead of thrown', () => {
  const bogus = path.join(tempRoot, 'renamed.ba2');
  nodeFs.writeFileSync(bogus, Buffer.alloc(64, 0x41));

  const described = describeArchive(bogus);

  assert.equal(described.ok, false);
  assert.equal(described.problem, 'broken');
  assert.match(described.error, /not a BA2 archive/);
});

test('a truncated file is reported instead of thrown', () => {
  const short = path.join(tempRoot, 'short.ba2');
  nodeFs.writeFileSync(short, Buffer.from('BTDX'));

  const described = describeArchive(short);

  assert.equal(described.ok, false);
  assert.equal(described.problem, 'broken');
  assert.match(described.error, /too small/);
});

test('a missing archive is reported instead of thrown', () => {
  const described = describeArchive(path.join(tempRoot, 'gone.ba2'));

  assert.equal(described.ok, false);
  assert.equal(described.available, true);
  // Not even opened, so nothing is known about its bytes: never a reason to refuse.
  assert.equal(described.problem, 'unknown');
});

test('a layout the reader does not implement is a limit, not damage', () => {
  // Every one of these is a working archive this reader stops on. The game may still
  // load them, so none of them may refuse an install.
  const version = patched(writeGnrlArchive(path.join(tempRoot, 'v99.ba2'),
    [{ path: 'interface/a.swf', data: Buffer.from('swf') }]),
    (buffer) => buffer.writeUInt32LE(99, 4));
  assert.equal(describeArchive(version).problem, 'limit');

  const playstation = patched(writeGnrlArchive(path.join(tempRoot, 'ps.ba2'),
    [{ path: 'interface/a.swf', data: Buffer.from('swf') }]),
    (buffer) => buffer.write('GNMF', 8, 'latin1'));
  assert.equal(describeArchive(playstation).problem, 'limit');

  // Two chunks in one record is a GNRL layout the reader does not implement.
  const chunks = patched(writeGnrlArchive(path.join(tempRoot, 'chunks.ba2'),
    [{ path: 'interface/a.swf', data: Buffer.from('swf') }]),
    (buffer) => buffer.writeUInt8(2, 24 + 13));
  assert.equal(describeArchive(chunks).problem, 'limit');

  assert.equal(describeArchive(writeDx10Archive(path.join(tempRoot, 'texture.ba2'))).problem,
    'limit');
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

/** An extension API for an install, recording the notifications it sends. */
function makeInstallApi(gamePath) {
  const notifications = [];

  return {
    notifications,
    api: {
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
    },
  };
}

/** A directory pair for an install that needs no game files. */
function installDirs(name) {
  const gamePath = path.join(tempRoot, 'game');
  const extractPath = path.join(tempRoot, name);
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
  nodeFs.mkdirSync(extractPath, { recursive: true });
  return { gamePath, extractPath };
}

test('a damaged .ba2 refuses the install and names the archive', async () => {
  const { gamePath, extractPath } = installDirs('extract-broken');

  // A header promising two records, in a file that stops after the header.
  const broken = Buffer.alloc(24);
  broken.write('BTDX', 0, 'latin1');
  broken.writeUInt32LE(1, 4);
  broken.write('GNRL', 8, 'latin1');
  broken.writeUInt32LE(2, 12);
  broken.writeBigUInt64LE(24n, 16);
  nodeFs.writeFileSync(path.join(extractPath, 'Broken.ba2'), broken);

  const { api, notifications } = makeInstallApi(gamePath);

  await assert.rejects(
    installAndRegisterArchives(['Broken.ba2'], extractPath, 'fallout76', undefined,
      undefined, false, 'C:/downloads/Broken.7z', undefined, api),
    (err) => err.constructor.name === 'UserCanceled');

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'error');
  assert.match(notifications[0].message, /Broken\.ba2/);
});

test('an archive in a layout the reader does not implement still installs', async () => {
  const { gamePath, extractPath } = installDirs('extract-unusual');
  const unusual = writeGnrlArchive(path.join(extractPath, 'Uncommon.ba2'),
    [{ path: 'interface/a.swf', data: Buffer.from('swf') }]);
  // Two chunks in one record: not damaged, just not implemented here.
  patched(unusual, (buffer) => buffer.writeUInt8(2, 24 + 13));

  const { api, notifications } = makeInstallApi(gamePath);

  const result = await installAndRegisterArchives(['Uncommon.ba2'], extractPath, 'fallout76',
    undefined, undefined, false, 'C:/downloads/Uncommon.7z', undefined, api);

  assert.deepEqual(result.instructions[0],
    { type: 'attribute', key: 'ba2archives', value: ['Uncommon.ba2'] });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'warning');
  assert.match(notifications[0].message, /Uncommon\.ba2/);
});

test('one notification names the mod and every unreadable archive', async () => {
  const gamePath = path.join(tempRoot, 'game');
  const extractPath = path.join(tempRoot, 'extract-many');
  nodeFs.mkdirSync(path.join(gamePath, 'Data'), { recursive: true });
  nodeFs.mkdirSync(extractPath, { recursive: true });
  // Unreadable here but not damaged: an unsupported version and PlayStation textures.
  patched(writeGnrlArchive(path.join(extractPath, 'One.ba2'),
    [{ path: 'interface/a.swf', data: Buffer.from('swf') }]),
    (buffer) => buffer.writeUInt32LE(99, 4));
  patched(writeGnrlArchive(path.join(extractPath, 'Two.ba2'),
    [{ path: 'interface/b.swf', data: Buffer.from('swf') }]),
    (buffer) => buffer.write('GNMF', 8, 'latin1'));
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

test('the vendored input hash is independent of line endings', () => {
  const lf = 'const format = 1;\nconst reader = 2;\n';
  const crlf = 'const format = 1;\r\nconst reader = 2;\r\n';
  const inputs = [{ file: 'scripts/vendor-entry.js', content: lf }];
  const crlfInputs = [{ file: 'scripts/vendor-entry.js', content: crlf }];

  assert.equal(hashInputs(inputs), hashInputs(crlfInputs));
});

/** Minimal BA2 header with the fields `readHeader` looks at. */
function ba2Header(version, kind, fileCount, nameTableOffset) {
  const header = Buffer.alloc(24);
  header.write('BTDX', 0, 'latin1');
  header.writeUInt32LE(version, 4);
  header.write(kind, 8, 4, 'latin1');
  header.writeUInt32LE(fileCount, 12);
  header.writeBigUInt64LE(BigInt(nameTableOffset), 16);
  return header;
}

function writeFile(file, buffer) {
  nodeFs.writeFileSync(file, buffer);
  return file;
}

/**
 * One fixture per classification pattern an archive can produce on open. Each
 * entry is `[needle, problem, make]`: `needle` is a substring of the pattern's
 * source that picks the fixture, and `make` writes the archive and returns its
 * path. Payload-level patterns have no fixture — the extension reads headers
 * only — so the registry test checks those against the vendored source instead.
 */
const REGISTRY = [
  ['file is too small', 'broken', (dir) =>
    writeFile(path.join(dir, 'tiny.ba2'), Buffer.from('BTDX'))],
  ['not a BA2 archive', 'broken', (dir) =>
    writeFile(path.join(dir, 'bogus.ba2'), Buffer.alloc(64, 0x41))],
  // Version 2 promises an 8-byte header extension the file does not have.
  ['truncated .*header', 'broken', (dir) =>
    writeFile(path.join(dir, 'truncated.ba2'), ba2Header(2, 'GNRL', 0, 0))],
  ['implausible file count', 'broken', (dir) =>
    writeFile(path.join(dir, 'counts.ba2'), ba2Header(1, 'GNRL', 0x7fffffff, 0))],
  ['record table needs', 'broken', (dir) =>
    writeFile(path.join(dir, 'table.ba2'), ba2Header(1, 'GNRL', 1000, 0))],
  // One DX10 record promising two chunks, with only the first chunk present.
  ['unexpected end of archive inside the record table', 'broken', (dir) => {
    const record = Buffer.alloc(24);
    record.write('dds\0', 4, 4, 'latin1');
    record.writeUInt8(2, 13); // chunk count
    record.writeUInt16LE(0x18, 14); // the implemented DX10 chunk header size
    return writeFile(path.join(dir, 'chunks.ba2'),
      Buffer.concat([ba2Header(1, 'DX10', 1, 0), record, Buffer.alloc(24)]));
  }],
  ['name table offset', 'broken', (dir) =>
    writeFile(path.join(dir, 'names.ba2'), ba2Header(1, 'GNRL', 0, 1000))],
  ['name table is truncated', 'broken', (dir) => {
    const file = writeGnrlArchive(path.join(dir, 'cut-names.ba2'),
      [{ path: 'interface/a.swf', data: Buffer.from('swf') }]);
    return writeFile(file, nodeFs.readFileSync(file).subarray(0, -10));
  }],
  ['unsupported BA2 version', 'limit', (dir) =>
    patched(writeGnrlArchive(path.join(dir, 'v99.ba2'),
      [{ path: 'interface/a.swf', data: Buffer.from('swf') }]),
      (buffer) => buffer.writeUInt32LE(99, 4))],
  ['unsupported archive type', 'limit', (dir) =>
    patched(writeGnrlArchive(path.join(dir, 'kind.ba2'),
      [{ path: 'interface/a.swf', data: Buffer.from('swf') }]),
      (buffer) => buffer.write('XXXX', 8, 'latin1'))],
  ['GNMF archives', 'limit', (dir) =>
    patched(writeGnrlArchive(path.join(dir, 'gnmf.ba2'),
      [{ path: 'interface/a.swf', data: Buffer.from('swf') }]),
      (buffer) => buffer.write('GNMF', 8, 'latin1'))],
  ['only single 0x10 byte chunks', 'limit', (dir) =>
    patched(writeGnrlArchive(path.join(dir, 'gnrl-chunks.ba2'),
      [{ path: 'interface/a.swf', data: Buffer.from('swf') }]),
      (buffer) => buffer.writeUInt8(2, 24 + 13))],
  ['unsupported texture chunk header size', 'limit', (dir) =>
    writeDx10Archive(path.join(dir, 'tex.ba2'))],
  ['only zlib', 'limit', (dir) => {
    // A version 3 header claiming the unsupported compression method 1.
    const v3 = Buffer.concat([ba2Header(3, 'GNRL', 0, 0), Buffer.alloc(12)]);
    v3.writeUInt32LE(1, 32); // header.compressionMethod, at 24 + 8
    return writeFile(path.join(dir, 'v3-codec.ba2'), v3);
  }],
];

test('every classification pattern still names an error the reader produces', () => {
  const vendored = nodeFs
    .readdirSync(path.join(repoRoot, 'third_party', 'ba2-toolkit', 'src', 'ba2'))
    .filter((file) => file.endsWith('.ts'))
    .map((file) => nodeFs.readFileSync(
      path.join(repoRoot, 'third_party', 'ba2-toolkit', 'src', 'ba2', file), 'utf8'))
    .join('\n');

  for (const [pattern, problem] of [
    ...BROKEN_MESSAGES.map((entry) => [entry, 'broken']),
    ...LIMIT_MESSAGES.map((entry) => [entry, 'limit']),
  ]) {
    const fixture = REGISTRY.find(([needle]) => pattern.source.includes(needle));
    if (fixture === undefined) {
      // A payload-level pattern the header-only reader cannot reach. The bundle
      // is byte-checked against these sources, so this still catches a rewording.
      assert.ok(vendored.match(pattern),
        `${pattern} no longer appears in the vendored source; recheck its classification`);
      continue;
    }

    const described = describeArchive(fixture[2](tempRoot));
    assert.equal(described.ok, false, `${pattern}: fixture was unexpectedly readable`);
    assert.match(described.error, pattern);
    assert.equal(described.problem, problem,
      `${described.error} classified ${described.problem}, expected ${problem}`);
  }
});

test('VENDORED.md records the same upstream commit as the build script', () => {
  const doc = nodeFs.readFileSync(
    path.join(repoRoot, 'third_party', 'ba2-toolkit', 'VENDORED.md'), 'utf8');
  const recorded = doc.match(/Commit: `([0-9a-f]{40})`/);
  assert.ok(recorded, 'VENDORED.md names the vendored upstream commit');
  assert.equal(recorded[1], UPSTREAM_COMMIT);
});
