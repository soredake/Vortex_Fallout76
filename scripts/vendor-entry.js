// Entry point esbuild bundles into lib/vendor/ba2-toolkit.cjs.
//
// Only the reading side of ba2-toolkit is exported: the extractor spawns worker
// threads from a file next to itself, which a single-file CommonJS bundle cannot
// provide, and the writer is not needed by this extension.
export { Ba2Archive, openArchive, openArchiveBuffer } from '../third_party/ba2-toolkit/src/ba2/reader.js';
export {
  BA2_MAGIC,
  GNRL_RECORD_SIZE,
  DX10_RECORD_SIZE,
  archiveCompression,
  entryCompression,
  isGnrlEntry,
  isTextureEntry,
} from '../third_party/ba2-toolkit/src/ba2/format.js';
