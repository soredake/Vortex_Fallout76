'use strict';

// Guards for the release artifact rather than for code: the release archive ships no
// node_modules, and the release workflow publishes whatever the version's changelog
// section says. Both fail silently unless something checks them.

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const path = require('node:path');

// `lib/game.js` reaches for `vortex-api`, which only exists inside Vortex.
const { install } = require('./helpers/vortex-stub');
const stub = install();
const { DLL_MOD_VERSION, HUD_WIDGETS_VERSION, UNIMAP_BOOKS_VERSION } =
  require(path.join(__dirname, '..', 'lib', 'game.js'));
test.after(() => stub.restore());

const root = path.join(__dirname, '..');
const pkg = JSON.parse(nodeFs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const info = JSON.parse(nodeFs.readFileSync(path.join(root, 'info.json'), 'utf8'));
const changelog = nodeFs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');

/** Whether a dotted version is at least `floor`, without pulling in semver. */
function atLeast(version, floor) {
  const left = String(version).split('.').map(Number);
  const right = String(floor).split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

function section(heading) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`## [${heading}]`));
  if (start === -1) return undefined;

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## ['));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

test('no runtime dependencies are declared', () => {
  // Anything listed here would be missing from the packaged extension.
  assert.deepEqual(pkg.dependencies || {}, {});
});

test('the tested Node floor is declared', () => {
  assert.match(pkg.engines && pkg.engines.node, />=\d+/);
});

test('the declared version can run every registered migration', () => {
  // Vortex runs migrations when the extension version changes, and each one is gated
  // on the version that introduced it. A declared version below the gate ships the
  // migration as dead code: it never runs for the users it was written for.
  for (const gate of [DLL_MOD_VERSION, HUD_WIDGETS_VERSION, UNIMAP_BOOKS_VERSION]) {
    assert.ok(atLeast(info.version, gate),
      `info.json ${info.version} is below the ${gate} migration gate`);
  }
});

test('the declared version has release notes, or Unreleased has new entries', () => {
  const notes = section(info.version) || section('Unreleased') || '';
  assert.match(notes, /^### /m, `CHANGELOG.md has no section for ${info.version} or Unreleased`);
  assert.match(notes, /^- /m, `CHANGELOG.md section for ${info.version} is empty`);
});
