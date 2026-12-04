'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { changelogWithRelease, isNewer } = require('../scripts/release');

test('isNewer compares dotted versions numerically', () => {
  assert.equal(isNewer('2.5.0', '2.4.0'), true);
  assert.equal(isNewer('2.10.0', '2.9.0'), true);
  assert.equal(isNewer('2.4.0', '2.5.0'), false);
  assert.equal(isNewer('2.5.0', '2.5.0'), false);
});

test('changelogWithRelease moves the Unreleased section to the released version', () => {
  const text = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '### Fixed',
    '',
    '- Something that was broken.',
    '',
    '## [2.4.0] - 2026-11-15',
    '',
    '### Fixed',
    '',
    '- An older fix.',
  ].join('\n');

  const moved = changelogWithRelease(text, '2.5.0', '2026-12-04');

  assert.ok(moved.includes('## [2.5.0] - 2026-12-04'), 'the released heading replaces Unreleased');
  assert.ok(!moved.includes('## [Unreleased]'), 'Unreleased is gone');
  assert.ok(moved.includes('- Something that was broken.'), 'the Unreleased entries move with it');
  assert.ok(moved.includes('## [2.4.0] - 2026-11-15'), 'earlier version sections are preserved');
});
