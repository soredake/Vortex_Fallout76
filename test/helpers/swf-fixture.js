'use strict';

const zlib = require('node:zlib');

function u30(value) {
  const bytes = [];
  let remaining = value >>> 0;
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining > 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining > 0);
  return Buffer.from(bytes);
}

function makeAbc({ classNames = [], stringLiterals = [] } = {}) {
  const qualifiedNames = [...new Set(['TestModule', ...classNames])].map((value) => {
    const separator = value.lastIndexOf('.');
    return separator < 0
      ? { namespace: '', name: value }
      : { namespace: value.slice(0, separator), name: value.slice(separator + 1) };
  });
  const namespaces = [...new Set(qualifiedNames.map((value) => value.namespace))];
  const strings = [...new Set([
    ...namespaces.filter((value) => value !== ''),
    ...qualifiedNames.map((value) => value.name),
    ...stringLiterals,
  ])];
  const stringIndexes = new Map(strings.map((value, index) => [value, index + 1]));
  const namespaceIndexes = new Map(namespaces.map((value, index) => [value, index + 1]));

  const stringPool = [u30(strings.length + 1)];
  for (const value of strings) {
    const bytes = Buffer.from(value, 'utf8');
    stringPool.push(u30(bytes.length), bytes);
  }

  const namespacePool = [u30(namespaces.length + 1)];
  for (const namespace of namespaces) {
    namespacePool.push(Buffer.from([0x16]), u30(namespace ? stringIndexes.get(namespace) : 0));
  }

  const multinames = [u30(qualifiedNames.length + 1)];
  for (const qualifiedName of qualifiedNames) {
    multinames.push(
      Buffer.from([0x07]),
      u30(namespaceIndexes.get(qualifiedName.namespace)),
      u30(stringIndexes.get(qualifiedName.name)),
    );
  }

  return Buffer.concat([
    Buffer.from([16, 0, 46, 0]), // ABC version 46.16
    u30(1), // int pool
    u30(1), // uint pool
    u30(1), // double pool
    ...stringPool,
    ...namespacePool,
    u30(1), // namespace set pool
    ...multinames,
  ]);
}

function swfTag(code, payload) {
  if (payload.length < 63) {
    const header = Buffer.alloc(2);
    header.writeUInt16LE((code << 6) | payload.length);
    return Buffer.concat([header, payload]);
  }

  const header = Buffer.alloc(6);
  header.writeUInt16LE((code << 6) | 63);
  header.writeUInt32LE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function makeSwf({ classNames = [], stringLiterals = [], signature = 'FWS' } = {}) {
  const abc = makeAbc({ classNames, stringLiterals });
  const doAbc = swfTag(82, Buffer.concat([
    Buffer.alloc(4),
    Buffer.from([0]),
    abc,
  ]));
  const end = Buffer.alloc(2);
  const body = Buffer.concat([
    Buffer.from([0x08, 0x00, 0x00, 0x18, 0x00, 0x00]), // empty RECT, frame rate and frame count
    doAbc,
    end,
  ]);
  const header = Buffer.alloc(8);
  header.write(signature, 0, 3, 'ascii');
  header[3] = 10;
  header.writeUInt32LE(body.length + 8, 4);

  if (signature === 'CWS') {
    return Buffer.concat([header, zlib.deflateSync(body)]);
  }
  return Buffer.concat([header, body]);
}

module.exports = { makeSwf };
