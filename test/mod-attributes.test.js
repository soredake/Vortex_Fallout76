'use strict';

// Every attribute the installer records needs a migration.
//
// The attributes are derived at install time (`ba2archives`, `rootDlls`, `hudwidgets`,
// `unimapbooks`), so a mod installed by an older version has no value for a new one.
// Each new attribute therefore needs a migration that reads it from the staged files,
// or the feature only works after a reinstall. This test fails when a recorded
// attribute is not read by lib/migration.js.

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const path = require('node:path');

const lib = path.join(__dirname, '..', 'lib');
const installerSource = nodeFs.readFileSync(path.join(lib, 'installer.js'), 'utf8');
const migrationSource = nodeFs.readFileSync(path.join(lib, 'migration.js'), 'utf8');

/** The attributes the installer writes onto a mod. */
function recordedAttributes() {
  const keys = [...installerSource.matchAll(/type: 'attribute', key: '([A-Za-z]+)'/g)]
    .map((match) => match[1]);
  return [...new Set(keys)];
}

test('the installer records the attributes this test knows about', () => {
  const keys = recordedAttributes();

  assert.ok(keys.length > 0, 'the installer records no attributes');
  for (const key of keys) {
    assert.ok(migrationSource.includes(`'${key}'`),
      `${key} is recorded at install time but no migration reads it`);
  }
});
