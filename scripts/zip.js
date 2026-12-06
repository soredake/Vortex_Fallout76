'use strict';

// Minimal .zip writer.
//
// The extension ships no dependencies, which used to mean shelling out to `zip` (not
// present on Windows) or to PowerShell's Compress-Archive. Compress-Archive turned out
// to write entry names with backslashes into the local header while the central
// directory keeps forward slashes, so the archive it produced is inconsistent enough
// that some readers reject it outright.
//
// Writing the container here instead gives one code path on every platform, the same
// bytes every time (fixed timestamp, sorted input), and nothing to install.

const zlib = require('node:zlib');

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;

const VERSION = 20; // 2.0, the version that introduced deflate
const DEFLATE = 8;
// Bit 11: the name and comment are UTF-8. Without it a reader falls back to the
// code page, and a non-ASCII file name comes out wrong.
const UTF8_FLAG = 0x0800;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;
// 1980-01-01 00:00, the earliest DOS timestamp, so builds do not differ by mtime or
// by the builder's timezone.
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? 0xEDB88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

/**
 * Builds an archive from `[{ name, data }]`.
 *
 * Names are normalized to forward slashes, which is what the format requires whatever
 * separators the caller passes. Returns the archive as a Buffer.
 */
function createZip(entries) {
  if (entries.length > MAX_UINT16) {
    throw new Error(`${entries.length} entries: a plain zip holds at most ${MAX_UINT16}`);
  }

  const parts = [];
  const centralParts = [];
  const seen = new Map();
  let offset = 0;

  for (const entry of entries) {
    const nameText = String(entry.name).replace(/\\/g, '/');
    const key = nameText.toLowerCase();
    // Two entries with one name (or two names differing only in case, which collide
    // on Windows) would extract over each other; the archive is a build product, so
    // this is a bug to fix rather than a duplicate to keep.
    if (seen.has(key)) {
      throw new Error(`duplicate entry "${nameText}" (already added as "${seen.get(key)}")`);
    }
    seen.set(key, nameText);

    const name = Buffer.from(nameText, 'utf8');
    const utf8 = name.some((byte) => byte > 0x7f) ? UTF8_FLAG : 0;
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const body = zlib.deflateRawSync(data);
    const checksum = crc32(data);

    if (body.length > MAX_UINT32 || data.length > MAX_UINT32) {
      throw new Error(`entry "${nameText}" exceeds the 4 GiB a plain zip holds`);
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(utf8, 6); // no descriptors, no encryption; UTF-8 name only when needed
    local.writeUInt16LE(DEFLATE, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // no extra field

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(VERSION, 4); // made by
    central.writeUInt16LE(VERSION, 6); // needed
    central.writeUInt16LE(utf8, 8);
    central.writeUInt16LE(DEFLATE, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // no extra field
    central.writeUInt16LE(0, 32); // no comment
    central.writeUInt16LE(0, 34); // first disk
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42); // where the local header starts

    parts.push(local, name, body);
    centralParts.push(central, name);
    offset += local.length + name.length + body.length;
    if (offset > MAX_UINT32) {
      throw new Error('the archive exceeds the 4 GiB a plain zip holds');
    }
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(0, 4); // this disk
  end.writeUInt16LE(0, 6); // disk with the central directory
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20); // no comment

  return Buffer.concat([...parts, centralDirectory, end]);
}

module.exports = { createZip, crc32 };
