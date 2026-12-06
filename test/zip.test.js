'use strict';

const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const path = require('node:path');

const { createZip, crc32 } = require(path.join(__dirname, '..', 'scripts', 'zip.js'));

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

/**
 * Reads an archive back through its central directory: names from both headers,
 * payload decompressed through the local header's offset. Checking the format this
 * way catches a writer that is only self-consistent.
 */
function readArchive(archive) {
  const end = archive.lastIndexOf(END);
  assert.notEqual(end, -1, 'no end-of-central-directory record');

  const count = archive.readUInt16LE(end + 10);
  let cursor = archive.readUInt32LE(end + 16);
  const entries = [];

  for (let i = 0; i < count; i += 1) {
    assert.equal(archive.readUInt32LE(cursor), CENTRAL, 'bad central directory signature');

    const compressedSize = archive.readUInt32LE(cursor + 20);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.toString('utf8', cursor + 46, cursor + 46 + nameLength);

    assert.equal(archive.readUInt32LE(localOffset), LOCAL, 'bad local header signature');
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const bodyStart = localOffset + 30 + localNameLength + localExtraLength;

    entries.push({
      name,
      localName: archive.toString('utf8', localOffset + 30, localOffset + 30 + localNameLength),
      localFlags: archive.readUInt16LE(localOffset + 6),
      centralFlags: archive.readUInt16LE(cursor + 8),
      data: zlib.inflateRawSync(archive.subarray(bodyStart, bodyStart + compressedSize)),
    });

    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

test('crc32 matches the reference value', () => {
  // The value the CRC-32/ISO-HDLC spec gives for "hello".
  assert.equal(crc32(Buffer.from('hello')), 0x3610a686);
});

test('createZip stores names and data a reader can recover', () => {
  const archive = createZip([
    { name: 'index.js', data: "console.log('hi');\n" },
    { name: 'assets/art.bin', data: Buffer.from([0, 1, 2, 255]) },
  ]);

  const entries = readArchive(archive);

  assert.deepEqual(entries.map((entry) => entry.name), ['index.js', 'assets/art.bin']);
  assert.equal(entries[0].data.toString(), "console.log('hi');\n");
  assert.deepEqual([...entries[1].data], [0, 1, 2, 255]);
});

test('createZip writes forward slashes into both headers', () => {
  // Compress-Archive wrote backslashes into the local header and slashes into the
  // central directory, which makes readers reject the archive.
  const [entry] = readArchive(createZip([{ name: 'lib\\game.js', data: 'x' }]));

  assert.equal(entry.name, 'lib/game.js');
  assert.equal(entry.localName, 'lib/game.js');
});

test('createZip output is reproducible', () => {
  const entries = [{ name: 'a.js', data: 'a' }, { name: 'lib/b.js', data: 'b' }];

  assert.deepEqual(createZip(entries), createZip(entries));
});

test('createZip flags UTF-8 names when they are not plain ASCII', () => {
  const [entry] = readArchive(createZip([{ name: 'lib/ünïcode.js', data: 'x' }]));

  assert.equal(entry.localFlags, 0x800);
  assert.equal(entry.centralFlags, 0x800);
});

test('createZip keeps the general-purpose flags clear for ASCII names', () => {
  const [entry] = readArchive(createZip([{ name: 'lib/game.js', data: 'x' }]));

  assert.equal(entry.localFlags, 0);
  assert.equal(entry.centralFlags, 0);
});

test('createZip refuses an entry list with duplicate names', () => {
  assert.throws(() => createZip([{ name: 'a.js', data: 'x' }, { name: 'a.js', data: 'y' }]),
    /duplicate entry/);
});
