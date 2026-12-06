# ba2-toolkit (vendored)

Bethesda BA2 (`BTDX`) archive reader, used to inspect the `.ba2` files a mod ships.

- Upstream: <https://github.com/soredake/ba2-toolkit>
- Commit: `44d9ce328085fd634a654f5fb220515e29fa6fed` ("fix: load Node types explicitly for TypeScript 7")
- License: GPL-3.0-or-later (see `LICENSE` here). This extension is GPL-3.0 too, so
  the combined work stays under the same license.

## Why the source is here and not a dependency

Upstream is not published to npm, and its `package.json` ships only `dist/`, which
the repository does not contain; a `github:` dependency would therefore install a
package without a `main` file. The reading modules are vendored instead and bundled
into `lib/vendor/ba2-toolkit.cjs` by `npm run build:vendor`, which keeps the
extension free of runtime dependencies: the bundle is committed, so packaging and
the tests need neither an install nor a network.

## What is vendored

Only the closure reachable from `src/ba2/reader.ts` — the file reader, the format
types, the DDS/DXGI helpers, LZ4 block decoding for Starfield v3 payloads, path
normalisation and the file/memory sources. `extract.ts` is deliberately excluded:
it starts worker threads from a file next to itself (`new URL('./worker.js',
import.meta.url)`), which a single-file CommonJS bundle cannot provide. The writer
is not bundled either: this extension reads archives, it does not create them.

Files are byte-for-byte upstream at that commit (`git diff` against a checkout of
the same commit shows nothing).

## Updating

1. Copy the changed files from upstream `src/ba2/` (`format.ts`, `reader.ts`,
   `source.ts`, `dds.ts`, `dxgi.ts`, `lz4.ts`, `paths.ts`) over the ones here, and
   note the new commit in this file and in `scripts/build-vendor.js`.
2. Run `npm install` once (esbuild is a dev dependency), then `npm run build:vendor`.
   The build takes the hashed input list from esbuild's own resolve graph and
   records it in `lib/vendor/ba2-toolkit.inputs.json`, so a module upstream starts
   importing needs no manual listing anywhere.
3. Run `npm test`. The bundle records a hash of its inputs, and `test/ba2.test.js`
   fails when the committed bundle no longer matches the vendored source — including
   when upstream rewords an error message that `lib/ba2.js` classifies by text.
