// Entry point esbuild bundles into lib/vendor/ba2-toolkit.cjs.
//
// Only `openArchive` is exported: the extension opens an archive to read its
// header, record table and name table (see lib/ba2.js), and never extracts
// payloads. The extractor is deliberately absent — it starts worker threads from
// a file next to itself, which a single-file CommonJS bundle cannot provide — and
// the writer is not needed: this extension does not create archives.
export { openArchive } from '../third_party/ba2-toolkit/src/ba2/reader.js';
