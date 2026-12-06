'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

// The install pipeline is pure; lib/installer.js only needs the game constants,
// which resolve the Documents INI path through the stubbed vortex-api.
const stub = install();
const { sanitizeDestination, detectWrapperFolder, stripWrapperFolder, isDocumentationFile } =
  require(path.join(__dirname, '..', 'lib', 'installer.js'));
test.after(() => stub.restore());

// Replays the installer's destination pipeline for a whole archive listing:
// drop documentation, detect a wrapper folder once, then strip it + sanitize each file.
function destinations(files) {
  const wrapper = detectWrapperFolder(files);
  return files
    .filter((f) => !(f.endsWith('/') || f.endsWith('\\')) && !isDocumentationFile(f))
    .map((f) => sanitizeDestination(stripWrapperFolder(f, wrapper)));
}

test('XSCAL loader mod: functional top-level folder is kept', () => {
  const files = [
    'XSCAL/',
    'XSCAL/Plugins/',
    'XSCAL/Plugins/BrowserHistory_lang.json',
    'XSCAL/Plugins/Fallout76_BrowserHistory.dll',
    'XSCAL/Plugins/Fallout76_BrowserHistory.dll.sig',
  ];
  assert.deepEqual(destinations(files), [
    'XSCAL/Plugins/BrowserHistory_lang.json',
    'XSCAL/Plugins/Fallout76_BrowserHistory.dll',
    'XSCAL/Plugins/Fallout76_BrowserHistory.dll.sig',
  ]);
});

test('single wrapper folder with ba2: stripped (SmootherFishing case)', () => {
  assert.deepEqual(destinations(['SmootherFishing/', 'SmootherFishing/SmootherFishing.ba2']),
    ['SmootherFishing.ba2']);
});

test('readme and install documentation is not deployed, and the wrapper is still stripped', () => {
  assert.deepEqual(destinations(['readme.txt', 'SmootherFishing/SmootherFishing.ba2']),
    ['SmootherFishing.ba2']);
  assert.deepEqual(destinations([
    'README.md',
    'INSTALL.txt',
    'INSTALL.md',
    'Docs/Readme - installation.txt',
    'Docs/Installation notes.txt',
    'Mod.ba2',
  ]), ['Mod.ba2']);
});

test('wrapper folder with ba2 and standard Data subfolder: stripped', () => {
  assert.deepEqual(destinations(['MyMod/MyMod.ba2', 'MyMod/textures/foo.dds']),
    ['MyMod.ba2', 'textures/foo.dds']);
});

test('wrapper folder with only an esm: stripped', () => {
  assert.deepEqual(destinations(['MyMod/', 'MyMod/MyMod.esm']), ['MyMod.esm']);
});

test('wrapper folder with only an ini is kept: an ini is not a mod root', () => {
  // Flattening would drop a config-only package's folder and leave a bare .ini in
  // Data/; only real content files mark a folder as a packaging wrapper.
  assert.deepEqual(destinations(['MyMod/', 'MyMod/config.ini']), ['MyMod/config.ini']);
});

test('bare ba2 at archive root: unchanged', () => {
  assert.deepEqual(destinations(['SomeMod.ba2']), ['SomeMod.ba2']);
});

test('Data folder: Data prefix stripped', () => {
  assert.deepEqual(destinations(['Data/', 'Data/Mod.ba2', 'Data/textures/foo.dds']),
    ['Mod.ba2', 'textures/foo.dds']);
});

test('nested Data/Data: both prefixes stripped', () => {
  assert.deepEqual(destinations(['Data/Data/Mod.ba2']), ['Mod.ba2']);
});

test('wrapper folder wrapping Data/: both levels stripped', () => {
  assert.deepEqual(destinations(['ModFolder/', 'ModFolder/Data/Mod.ba2']), ['Mod.ba2']);
});

test('standard Data subfolders keep their structure', () => {
  assert.deepEqual(destinations(['interface/foo.swf', 'textures/bar.dds']),
    ['interface/foo.swf', 'textures/bar.dds']);
});

test('multiple top-level folders (e.g. MCM + interface): untouched', () => {
  assert.deepEqual(destinations(['MCM/config.json', 'interface/foo.swf']),
    ['MCM/config.json', 'interface/foo.swf']);
});

test('two content folders: untouched (no risky blanket stripping)', () => {
  assert.deepEqual(destinations(['ModA/a.ba2', 'ModB/b.ba2']), ['ModA/a.ba2', 'ModB/b.ba2']);
});

test('wrapper detection is case-insensitive', () => {
  assert.deepEqual(destinations(['SmootherFishing/SmootherFishing.BA2']),
    ['SmootherFishing.BA2']);
  assert.deepEqual(destinations(['Data/Mod.ba2']), ['Mod.ba2']);
});

test('backslash-separated archive paths are handled', () => {
  assert.deepEqual(destinations(['SmootherFishing\\SmootherFishing.ba2']),
    ['SmootherFishing.ba2']);
  assert.deepEqual(destinations(['XSCAL\\Plugins\\Fallout76_BrowserHistory.dll']),
    ['XSCAL\\Plugins\\Fallout76_BrowserHistory.dll']);
});

test('known trade-off: wrapper with ba2 at root AND a functional subfolder flattens both', () => {
  // A single top-level folder whose root level holds a .ba2 wins the strip, so a
  // nested functional folder (e.g. Plugins/) gets flattened too. Vanishingly rare;
  // documented here so a future change of this behavior is a conscious decision.
  assert.deepEqual(destinations(['MyMod/MyMod.ba2', 'MyMod/Plugins/x.dll']),
    ['MyMod.ba2', 'Plugins/x.dll']);
});

test('detectWrapperFolder: data and standard dirs are never wrappers', () => {
  assert.equal(detectWrapperFolder(['Data/Mod.ba2']), undefined);
  assert.equal(detectWrapperFolder(['textures/foo.dds']), undefined);
  // Two different top-level folders -> no single wrapper
  assert.equal(detectWrapperFolder(['a/x.ba2', 'b/textures/x.dds']), undefined);
});

test('detectWrapperFolder: folder with only non-standard subfolders is functional', () => {
  assert.equal(detectWrapperFolder(['XSCAL/Plugins/x.dll']), undefined);
});

test('stripWrapperFolder: non-matching paths pass through untouched', () => {
  assert.equal(stripWrapperFolder('Other/Mod.ba2', 'mymod'), 'Other/Mod.ba2');
  assert.equal(stripWrapperFolder('Mod.ba2', 'mymod'), 'Mod.ba2');
  assert.equal(stripWrapperFolder('MyMod/Mod.ba2', undefined), 'MyMod/Mod.ba2');
});

test('sanitizeDestination: leading slashes normalized, lone Data removed by the installer', () => {
  assert.equal(sanitizeDestination('/leading/file.txt'), 'leading/file.txt');
  assert.equal(sanitizeDestination('\\leading\\file.txt'), 'leading\\file.txt');
});

test('sanitizeDestination: paths that escape the game folder are dropped', () => {
  // Destinations come from the archive, so a `..` segment has to be dropped rather
  // than resolved into the game folder or above it.
  assert.equal(sanitizeDestination('../../../../etc/hosts'), '');
  assert.equal(sanitizeDestination('MyMod/../../evil.txt'), '');
});
