# LZMA-JS (vendored)

LZMA decompressor used for `ZWS`-compressed SWF files.

- Upstream: <https://github.com/nmrugg/LZMA-JS>
- Package: `lzma` 2.3.2
- File: `src/lzma-d.js`, copied verbatim to `lib/vendor/lzma-decompress.cjs`
- License: MIT (see `LICENSE` here; the same text ships as
  `lib/vendor/LZMA-LICENSE`)
- Copyright: © 2015 Nathan Rugg

## Why it is vendored

Vortex loads the extension as CommonJS and the extension ships no runtime
dependencies. Node has no built-in LZMA decoder. This is the decompression-only
build, which runs synchronously when called without a callback.

## Updating

Copy `src/lzma-d.js` from the tagged release over `lib/vendor/lzma-decompress.cjs`.
Keep the `lib/vendor/lzma-decompress.cjs text eol=lf` rule in `.gitattributes`
so the file stays byte-identical, then run `npm test`. The ZWS fixtures in
`test/swf.test.js` were compressed with this library and cross-checked with
`xz --format=lzma`; regenerate them only if the fixture class list changes.
