'use strict';

// A .ba2 fixture for tests that need a real archive the bundled reader can open.
//
// Fallout 76 ships version 1 `GNRL` archives: the 24 byte `BTDX` header, one 36
// byte record per file, the stored payloads and the name table at the end.
// Payloads use `packedSize = 0`, which the format defines as "stored verbatim", so
// the fixture needs no compressor and still exercises the real record parsing.

const nodeFs = require('node:fs');
const path = require('node:path');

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

  nodeFs.mkdirSync(path.dirname(file), { recursive: true });
  nodeFs.writeFileSync(file, Buffer.concat([header, records, ...payloads, nameTable]));
  return file;
}

module.exports = { writeGnrlArchive };
