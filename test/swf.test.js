'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { makeSwf } = require('./helpers/swf-fixture');
const { hasHudToolsIndicators, isHudModLoaderWidget } = require('../lib/swf');

// The classes the HUDTools modder guide requires a HUDModLoader widget to embed.
const HUDTOOLS_CLASSES = [
  'SharedHUDTools',
  'Shared.GlobalFunc',
  'Shared.HUDModes',
  'Shared.AS3.Data.BSUIDataManager',
  'Shared.AS3.Data.UIDataFromClient',
];
// The shared prerequisites, which most of the game's own interface SWFs contain.
const PREREQUISITE_CLASSES = HUDTOOLS_CLASSES.filter((name) => name !== 'SharedHUDTools');

// ZWS SWFs made from the same fixture bodies and compressed with LZMA-JS. The
// stream was cross-checked with `xz --format=lzma`. Regenerate these if the class
// list above changes.
const HUDTOOLS_ZWS = Buffer.from(
  'WldTD6QAAACKAAAAXQAAgAAABAAwzC9LVl7LmwRaLS3fqgI9XyIcFAlCmIUnkxZZWNVvxq5aW7DX88O0AHqOv1sjCmMMBeuEmIvNf72fd+LUbX1UN2otUlPYkNH5vhohVaetbuNwESIVQTDld0M7QGQrC69Xrbh+KympVHsVcC90YhJIglIQm0OInwTN5CGrxkzcsFxt/8BkgAA=',
  'base64',
);
const PREREQUISITE_ZWS = Buffer.from(
  'WldTD5IAAAB+AAAAXQAAgAAABAAwzC9LVl6C9YK35x0CoJplFzNHxD0eTvbA8I/7gOuyu3PzdmnQQrSNN7ZF4Z0RTNjcn3FYNFevZhT4Y/ar95rlm4RSTfhZ8A57ofv9L+WHOlO0or5wPlF8BWnP4qn6n7d0qBdeHKm+GVYV7l6AI9Z0PzEBRJsj/+cUKAA=',
  'base64',
);

test('recognizes SharedHUDTools ActionScript class references in an uncompressed SWF', () => {
  const swf = makeSwf({ classNames: HUDTOOLS_CLASSES });

  assert.equal(hasHudToolsIndicators(swf), true);
});

test('recognizes SharedHUDTools ActionScript class references in a compressed SWF', () => {
  const swf = makeSwf({ classNames: HUDTOOLS_CLASSES, signature: 'CWS' });

  assert.equal(hasHudToolsIndicators(swf), true);
});

test('recognizes the classes by their simple names too', () => {
  const swf = makeSwf({
    classNames: ['SharedHUDTools', 'GlobalFunc', 'HUDModes', 'BSUIDataManager', 'UIDataFromClient'],
  });

  assert.equal(hasHudToolsIndicators(swf), true);
});

test('does not classify SWFs with only common prerequisite class names', () => {
  const swf = makeSwf({ classNames: PREREQUISITE_CLASSES });

  assert.equal(hasHudToolsIndicators(swf), false);
});

test('does not classify a SWF merely because SharedHUDTools is a string literal', () => {
  const swf = makeSwf({ stringLiterals: ['SharedHUDTools'] });

  assert.equal(hasHudToolsIndicators(swf), false);
});

test('recognizes a HUDModLoader widget that asserts a HUDMenu host', () => {
  const swf = makeSwf({
    classNames: ['AutoCasualTeam', 'Shared.AS3.Data.BSUIDataManager'],
    stringLiterals: ['requires-HUDMenu-host!'],
  });

  assert.equal(isHudModLoaderWidget(swf), true);
  assert.equal(hasHudToolsIndicators(swf), false);
});

test('recognizes the HUDMenu-host assertion in a compressed SWF', () => {
  const swf = makeSwf({
    stringLiterals: ['requires-HUDMenu-host!'],
    signature: 'CWS',
  });

  assert.equal(isHudModLoaderWidget(swf), true);
});

test('does not treat the shared prerequisites as a HUDModLoader widget', () => {
  assert.equal(isHudModLoaderWidget(makeSwf({ classNames: PREREQUISITE_CLASSES })), false);
});

test('isHudModLoaderWidget also recognizes the HUDTools classes', () => {
  assert.equal(isHudModLoaderWidget(HUDTOOLS_ZWS), true);
});

test('recognizes HUDTools classes in an LZMA-compressed (ZWS) SWF', () => {
  assert.equal(hasHudToolsIndicators(HUDTOOLS_ZWS), true);
});

test('does not classify a ZWS SWF with only the common prerequisite classes', () => {
  assert.equal(hasHudToolsIndicators(PREREQUISITE_ZWS), false);
});

test('rejects a ZWS SWF with damaged compressed data', () => {
  const damaged = Buffer.from(HUDTOOLS_ZWS);
  damaged[25] ^= 0xff;
  assert.equal(hasHudToolsIndicators(damaged), false);
});

test('rejects malformed or unsupported SWF data', () => {
  assert.equal(hasHudToolsIndicators(Buffer.from('not a swf')), false);
  assert.equal(hasHudToolsIndicators(makeSwf({
    classNames: ['SharedHUDTools'],
    signature: 'ABC',
  })), false);
});
