'use strict';

const zlib = require('node:zlib');

const MAX_SWF_BYTES = 32 * 1024 * 1024;
const MAX_POOL_ENTRIES = 100000;

// The HUDTools modder guide says to embed SharedHUDTools and its Shared API
// dependencies in a HUDTools-enabled SWF. The shared prerequisites alone are not
// enough: most of the game's original SWFs contain them. SharedHUDTools is what
// tells a HUDModLoader widget apart from the game's own interface SWF.
const HUDTOOLS_CLASS_NAMES = [
  'SharedHUDTools',
  'Shared.GlobalFunc',
  'Shared.HUDModes',
  'Shared.AS3.Data.BSUIDataManager',
  'Shared.AS3.Data.UIDataFromClient',
];

// A HUDModLoader build does not have to embed the HUDTools utilities. A build that
// only needs the loader's HUDMenu host can assert this in its ActionScript; the
// standalone build of the same mod does not have the assertion. Auto Casual Team's
// HUDModLoader download is one example.
const HUDMENU_HOST_MARKER = 'requires-HUDMenu-host!';

function readU30(buffer, state) {
  let value = 0;

  for (let index = 0; index < 5; index += 1) {
    if (state.offset >= buffer.length) throw new RangeError('truncated ABC value');
    const byte = buffer[state.offset];
    state.offset += 1;
    if (index === 4 && (byte & 0x7c) !== 0) throw new RangeError('invalid ABC u30');
    value += (byte & 0x7f) * (2 ** (index * 7));
    if ((byte & 0x80) === 0) return value;
  }

  throw new RangeError('invalid ABC u30');
}

function readByte(buffer, state) {
  if (state.offset >= buffer.length) throw new RangeError('truncated ABC byte');
  const value = buffer[state.offset];
  state.offset += 1;
  return value;
}

function readCount(buffer, state) {
  const count = readU30(buffer, state);
  if (count > MAX_POOL_ENTRIES || count > buffer.length + 1) {
    throw new RangeError('implausible ABC pool count');
  }
  return count;
}

function skipU32(buffer, state) {
  for (let index = 0; index < 5; index += 1) {
    const byte = readByte(buffer, state);
    if ((byte & 0x80) === 0) return;
  }
  throw new RangeError('invalid ABC integer');
}

function skipBytes(buffer, state, length) {
  if (length < 0 || state.offset + length > buffer.length) {
    throw new RangeError('truncated ABC pool');
  }
  state.offset += length;
}

function abcClassNames(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return new Set();
  const state = { offset: 4 }; // minor and major ABC versions

  const intCount = readCount(buffer, state);
  for (let index = 1; index < intCount; index += 1) skipU32(buffer, state);

  const uintCount = readCount(buffer, state);
  for (let index = 1; index < uintCount; index += 1) skipU32(buffer, state);

  const doubleCount = readCount(buffer, state);
  skipBytes(buffer, state, Math.max(0, doubleCount - 1) * 8);

  const stringCount = readCount(buffer, state);
  const strings = [''];
  for (let index = 1; index < stringCount; index += 1) {
    const length = readU30(buffer, state);
    if (length > buffer.length - state.offset) throw new RangeError('truncated ABC string');
    strings.push(buffer.toString('utf8', state.offset, state.offset + length));
    state.offset += length;
  }

  const namespaceCount = readCount(buffer, state);
  const namespaces = [''];
  for (let index = 1; index < namespaceCount; index += 1) {
    readByte(buffer, state); // namespace kind
    const nameIndex = readU30(buffer, state);
    if (nameIndex >= strings.length) throw new RangeError('invalid ABC namespace name');
    namespaces.push(strings[nameIndex]);
  }

  const namespaceSetCount = readCount(buffer, state);
  const namespaceSets = [[]];
  for (let index = 1; index < namespaceSetCount; index += 1) {
    const count = readCount(buffer, state);
    const set = [];
    for (let item = 0; item < count; item += 1) {
      const namespaceIndex = readU30(buffer, state);
      if (namespaceIndex >= namespaces.length) throw new RangeError('invalid ABC namespace');
      set.push(namespaces[namespaceIndex]);
    }
    namespaceSets.push(set);
  }

  const multinameCount = readCount(buffer, state);
  const names = new Set();
  for (let index = 1; index < multinameCount; index += 1) {
    const kind = readByte(buffer, state);
    if (kind === 0x07 || kind === 0x0d) { // QName / QNameA
      const namespaceIndex = readU30(buffer, state);
      const nameIndex = readU30(buffer, state);
      if (namespaceIndex >= namespaces.length || nameIndex >= strings.length) {
        throw new RangeError('invalid ABC QName');
      }
      names.add(namespaces[namespaceIndex]
        ? `${namespaces[namespaceIndex]}.${strings[nameIndex]}`
        : strings[nameIndex]);
    } else if (kind === 0x0f || kind === 0x10) { // RTQName / RTQNameA
      const nameIndex = readU30(buffer, state);
      if (nameIndex >= strings.length) throw new RangeError('invalid ABC RTQName');
    } else if (kind === 0x11 || kind === 0x12) { // RTQNameL / RTQNameLA
      // The name and namespace are resolved at runtime.
    } else if (kind === 0x09 || kind === 0x0e) { // Multiname / MultinameA
      const nameIndex = readU30(buffer, state);
      const setIndex = readU30(buffer, state);
      if (nameIndex >= strings.length || setIndex >= namespaceSets.length) {
        throw new RangeError('invalid ABC multiname');
      }
      for (const namespace of namespaceSets[setIndex]) {
        names.add(namespace ? `${namespace}.${strings[nameIndex]}` : strings[nameIndex]);
      }
    } else if (kind === 0x1b || kind === 0x1c) { // MultinameL / MultinameLA
      const setIndex = readU30(buffer, state);
      if (setIndex >= namespaceSets.length) throw new RangeError('invalid ABC multiname set');
    } else if (kind === 0x1d) { // TypeName
      const baseNameIndex = readU30(buffer, state);
      if (baseNameIndex >= multinameCount) throw new RangeError('invalid ABC type name');
      const parameterCount = readCount(buffer, state);
      for (let parameter = 0; parameter < parameterCount; parameter += 1) {
        const typeIndex = readU30(buffer, state);
        if (typeIndex >= multinameCount) throw new RangeError('invalid ABC type parameter');
      }
    } else {
      throw new RangeError(`unsupported ABC multiname kind ${kind}`);
    }
  }

  return names;
}

// Loaded lazily: a packaging mistake costs only ZWS SWFs, not every file.
let lzmaDecompress;

function decodeLzma(payload) {
  if (lzmaDecompress === undefined) {
    try {
      lzmaDecompress = require('./vendor/lzma-decompress.cjs').LZMA.decompress;
    } catch (err) {
      lzmaDecompress = null;
    }
  }
  if (!lzmaDecompress) throw new Error('the bundled LZMA decoder is missing');
  return lzmaDecompress(payload);
}

function swfBody(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || buffer.length > MAX_SWF_BYTES) {
    return undefined;
  }

  const signature = buffer.toString('ascii', 0, 3);
  const declaredLength = buffer.readUInt32LE(4);
  if (declaredLength < 8 || declaredLength > MAX_SWF_BYTES) return undefined;

  let body;
  if (signature === 'FWS') {
    if (buffer.length !== declaredLength) return undefined;
    body = buffer.subarray(8);
  } else if (signature === 'CWS') {
    try {
      body = zlib.inflateSync(buffer.subarray(8), { maxOutputLength: MAX_SWF_BYTES - 8 });
    } catch (err) {
      return undefined;
    }
    if (body.length + 8 !== declaredLength) return undefined;
  } else if (signature === 'ZWS') {
    // ZWS after the 8-byte header: compressed length (u32), 5-byte LZMA
    // properties, then the LZMA stream. FileLength is the uncompressed total
    // length, and the stream ends with the LZMA end marker instead of a stored
    // size.
    if (buffer.length < 17) return undefined;
    const compressedLength = buffer.readUInt32LE(8);
    if (compressedLength === 0 || compressedLength > MAX_SWF_BYTES) return undefined;
    if (17 + compressedLength !== buffer.length) return undefined;

    const uncompressedLength = declaredLength - 8;
    if (uncompressedLength <= 0 || uncompressedLength > MAX_SWF_BYTES - 8) return undefined;

    try {
      // The vendored decoder wants a standard LZMA-alone header: the SWF's
      // 5 properties plus the uncompressed size as a little-endian 64-bit value.
      const lzmaHeader = Buffer.alloc(13);
      buffer.copy(lzmaHeader, 0, 12, 17);
      lzmaHeader.writeUInt32LE(uncompressedLength >>> 0, 5);
      lzmaHeader.writeUInt32LE(0, 9);

      const decoded = decodeLzma(Buffer.concat([
        lzmaHeader,
        buffer.subarray(17, 17 + compressedLength),
      ]));
      body = Buffer.from(decoded, 'latin1');
    } catch (err) {
      return undefined;
    }

    if (body.length !== uncompressedLength) return undefined;
  } else {
    return undefined;
  }

  return body;
}

function abcBlocks(body) {
  if (!Buffer.isBuffer(body) || body.length < 6) return [];
  const rectBits = body[0] >> 3;
  let offset = Math.ceil((5 + (4 * rectBits)) / 8) + 4; // RECT, frame rate, frame count
  if (offset > body.length) return [];

  const blocks = [];
  while (offset + 2 <= body.length) {
    const header = body.readUInt16LE(offset);
    offset += 2;
    const code = header >> 6;
    let length = header & 0x3f;
    if (length === 0x3f) {
      if (offset + 4 > body.length) return [];
      length = body.readUInt32LE(offset);
      offset += 4;
    }
    if (length > body.length - offset) return [];

    const end = offset + length;
    if (code === 72) { // DoABC
      blocks.push(body.subarray(offset, end));
    } else if (code === 82) { // DoABCDefine: flags, name, then ABC
      if (length >= 5) {
        let abcOffset = offset + 4;
        while (abcOffset < end && body[abcOffset] !== 0) abcOffset += 1;
        if (abcOffset < end) blocks.push(body.subarray(abcOffset + 1, end));
      }
    }

    offset = end;
    if (code === 0) break; // End tag
  }

  return blocks;
}

function simpleClassName(qualifiedName) {
  const separator = qualifiedName.lastIndexOf('.');
  return separator < 0 ? qualifiedName : qualifiedName.slice(separator + 1);
}

function hasHudToolsClasses(body) {
  const required = HUDTOOLS_CLASS_NAMES.map((name) => [name, simpleClassName(name)]);

  try {
    return abcBlocks(body).some((abc) => {
      const names = abcClassNames(abc);
      return required.every(([qualified, simple]) =>
        names.has(qualified) || names.has(simple));
    });
  } catch (err) {
    return false;
  }
}

/**
 * True when an SWF's ActionScript multiname pool references SharedHUDTools and
 * the core HUDTools API classes documented by the loader's modder instructions.
 *
 * A class counts by its fully qualified name or its simple name: a SWF may keep
 * the `Shared.`/`Shared.AS3.Data.` namespaces or import a class into another one.
 * SharedHUDTools is the indicator; the shared prerequisites are what a HUDTools
 * widget and the game's own interaction SWFs have in common.
 */
function hasHudToolsIndicators(buffer) {
  const body = swfBody(buffer);
  return body ? hasHudToolsClasses(body) : false;
}

/**
 * True when an SWF is a HUDModLoader widget.
 *
 * Most widgets embed the HUDTools classes (`hasHudToolsIndicators`). Some builds
 * only need the loader's HUDMenu host and assert `requires-HUDMenu-host!` in their
 * ActionScript instead; Auto Casual Team's HUDModLoader download is one. The marker
 * is an explicit declaration that the SWF belongs in hudmodloader.ini, and the
 * standalone build of the same mod does not carry it. The caller still decides the
 * path: only `interface/*.swf` files that are not framework names qualify.
 */
function isHudModLoaderWidget(buffer) {
  const body = swfBody(buffer);
  if (!body) return false;
  return body.includes(HUDMENU_HOST_MARKER) || hasHudToolsClasses(body);
}

module.exports = {
  MAX_SWF_BYTES,
  HUDTOOLS_CLASS_NAMES,
  hasHudToolsIndicators,
  isHudModLoaderWidget,
};
