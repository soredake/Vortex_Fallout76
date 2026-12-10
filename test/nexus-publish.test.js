'use strict';

const { extractChangelogSection, markdownToNexusBbcode } = require('../scripts/nexus-publish');

function normalize(text) {
  return String(text).replace(/\r\n/g, '\n').trim();
}

const CHANGELOG = normalize(`
# Changelog

## [Unreleased]

### Added

- Pending thing.

## [2.6.1] - 2026-12-10

### Added

- Added **bold** and *italic* and a [link](https://example.com).

### Fixed

- Fixed thing.
  - nested detail

## [2.6.0] - 2026-12-05

- Old.
`);

const { test } = require('node:test');
const assert = require('node:assert');

test('extractChangelogSection returns released section body', () => {
  const section = extractChangelogSection(CHANGELOG, '2.6.1');
  assert.match(section, /### Added/);
  assert.match(section, /Added \*\*bold\*\*/);
  assert.match(section, /### Fixed/);
  assert.doesNotMatch(section, /## \[2.6.1\]/);
  assert.doesNotMatch(section, /Old\./);
});

test('extractChangelogSection throws when missing', () => {
  assert.throws(() => extractChangelogSection(CHANGELOG, '9.9.9'), /no changelog entry/i);
});

test('markdownToNexusBbcode converts common markdown conservatively', () => {
  const bb = markdownToNexusBbcode('### Added\n\n- Item **bold** and *it* and `code` and [x](https://e.com)\n  - nested\n\nParagraph.');
  assert.match(bb, /\[heading\]Added\[\/heading\]/);
  assert.match(bb, /\[list\]/);
  assert.match(bb, /\[\*\] Item \[b\]bold\[\/b\] and \[i\]it\[\/i\] and \[font=Courier New\]code\[\/font\] and \[url=https:\/\/e\.com\]x\[\/url\]/);
  assert.match(bb, /\[\*\] nested/);
  assert.match(bb, /Paragraph\./);
  assert.doesNotMatch(bb, /\*\*/);
});

test('markdownToNexusBbcode escapes bbcode brackets in text', () => {
  const bb = markdownToNexusBbcode('Hello [b]world[/b]');
  assert.equal(bb.includes('[b]world[/b]'), false);
  assert.match(bb, /Hello/);
});
