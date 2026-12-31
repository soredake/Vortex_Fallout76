'use strict';

const {
  extractChangelogSection,
  markdownToNexusBbcode,
  renderStickyPost,
  renderTemplate,
  resolveModReference,
  syncModDescription,
  writeStickyPostReminder,
  normalizeBaseUrl,
  renderReleaseContent,
  putUpload,
  publish,
} = require('../scripts/nexus-publish');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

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

test('publish gives the uploaded file a stable title and empty description', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-publish-'));
  const archivePath = path.join(dir, 'extension.zip');
  const changelogPath = path.join(dir, 'CHANGELOG.md');
  fs.writeFileSync(archivePath, 'archive');
  fs.writeFileSync(changelogPath, CHANGELOG);
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options = {}) => {
    const route = String(url);
    let data = {};
    if (route.includes('/games/')) data = { id: 'mod' };
    else if (route.endsWith('/versions') && !options.method) data = { versions: [] };
    else if (route.endsWith('/uploads') && options.method === 'POST') data = { id: 'upload', presigned_url: 'https://storage.example/upload' };
    else if (route.endsWith('/uploads/upload') && !options.method) data = { state: 'available' };
    else if (route.endsWith('/versions') && options.method === 'POST') {
      payload = JSON.parse(options.body);
      data = { version: { id: 'new-version' } };
    }
    return { ok: true, status: 200, async text() { return JSON.stringify({ data }); } };
  };
  try {
    await publish({ apiKey: 'test', gameDomain: 'fallout76', modId: '1', fileId: 'file', version: '2.6.1', archivePath, changelogPath, skipDescription: true, skipStickyPost: true, dryRun: false });
    assert.equal(payload.name, 'Fallout 76 extension');
    assert.equal(payload.description, '');
    assert.equal(payload.version, '2.6.1');
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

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

test('markdownToNexusBbcode avoids extra blank lines around headings and lists', () => {
  const markdown = '# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\n## Added\n\n- One\n- Two\n\n## Fixed\n\n1. Three\n\nClosing paragraph.';
  assert.equal(markdownToNexusBbcode(markdown), '[heading]Title[/heading]\nFirst paragraph.\n\nSecond paragraph.\n[heading]Added[/heading]\n[list]\n[*] One\n[*] Two\n[/list]\n[heading]Fixed[/heading]\n[list=1]\n[*] Three\n[/list]\nClosing paragraph.');
});

test('markdownToNexusBbcode joins wrapped lines into one list item or paragraph', () => {
  const bb = markdownToNexusBbcode('- First line\n  continues here **bold\n  span**\n- Second\n\nPlain\nline.');
  assert.equal(bb, '[list]\n[*] First line continues here [b]bold span[/b]\n[*] Second\n[/list]\nPlain line.');
});

test('markdownToNexusBbcode restores inline code nested inside bold text', () => {
  const bb = markdownToNexusBbcode('- **Shorten `sResourceArchive2List` when it is too long**');
  assert.equal(bb, '[list]\n[*] [b]Shorten [font=Courier New]sResourceArchive2List[/font] when it is too long[/b]\n[/list]');
});

test('markdownToNexusBbcode escapes bbcode brackets in text', () => {
  const bb = markdownToNexusBbcode('Hello [b]world[/b]');
  assert.equal(bb.includes('[b]world[/b]'), false);
  assert.match(bb, /Hello/);
});

test('normalizeBaseUrl targets Nexus Mods v3 exactly once', () => {
  assert.equal(normalizeBaseUrl(''), 'https://api.nexusmods.com/v3');
  assert.equal(normalizeBaseUrl('https://api.nexusmods.com'), 'https://api.nexusmods.com/v3');
  assert.equal(normalizeBaseUrl('https://api.nexusmods.com/'), 'https://api.nexusmods.com/v3');
  assert.equal(normalizeBaseUrl('https://api.nexusmods.com/v3/'), 'https://api.nexusmods.com/v3');
  assert.equal(normalizeBaseUrl('https://nexus.test/v3'), 'https://nexus.test/v3');
});

test('renderTemplate replaces release placeholders without regex replacement pitfalls', () => {
  const out = renderTemplate('{{version}} {{version}} {{release_notes}} {{download_url}}', {
    version: '2.6.1',
    release_notes: '$& literal',
    download_url: 'https://example.com/files?a=1&b=2',
  });
  assert.equal(out, '2.6.1 2.6.1 $& literal https://example.com/files?a=1&b=2');
});

test('renderStickyPost emits release BBCode with changelog and download link', () => {
  const bb = renderStickyPost({
    template: '# {{name}} {{version}} released\n\n{{release_notes}}\n\n[Download]({{download_url}})',
    name: 'Vortex Fallout 76',
    version: '2.6.1',
    releaseNotes: '### Added\n\n- **Automation** for Nexus.',
    downloadUrl: 'https://www.nexusmods.com/site/mods/110?tab=files',
  });
  assert.match(bb, /\[heading\]Vortex Fallout 76 2\.6\.1 released\[\/heading\]/);
  assert.match(bb, /\[heading\]Added\[\/heading\]/);
  assert.match(bb, /\[\*\] \[b\]Automation\[\/b\] for Nexus\./);
  assert.match(bb, /\[url=https:\/\/www\.nexusmods\.com\/site\/mods\/110\?tab=files\]Download\[\/url\]/);
  assert.doesNotMatch(bb, /\{\{/);
});

test('renderReleaseContent converts description source to BBCode', () => {
  const { description, stickyPost } = renderReleaseContent({
    descriptionMarkdown: '# Fallout 76\n\nVortex support.',
    postTemplate: '{{version}}\n\n{{release_notes}}',
    name: 'Vortex Fallout 76',
    version: '2.6.1',
    releaseNotes: '- Fixed.',
    downloadUrl: 'https://example.com',
  });
  assert.match(description, /\[heading\]Fallout 76\[\/heading\]/);
  assert.match(description, /Vortex support\./);
  assert.match(stickyPost, /2\.6\.1/);
  assert.match(stickyPost, /\[\*\] Fixed\./);
});

test('resolveModReference uses game-scoped mod id and returns unique id', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ data: { id: '9856949944430', game_scoped_id: '110', description: 'old' } });
      },
    };
  };
  try {
    const ref = await resolveModReference('https://api.nexusmods.com/v3', 'secret', 'site', '110');
    assert.equal(ref.id, '9856949944430');
    assert.equal(ref.gameScopedId, '110');
    assert.equal(ref.description, 'old');
    assert.equal(calls[0].url, 'https://api.nexusmods.com/v3/games/site/mods/110');
    assert.equal(calls[0].options.headers.apikey, 'secret');
  } finally { global.fetch = originalFetch; }
});

test('syncModDescription patches raw BBCode only when changed', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if ((options.method || 'GET') === 'GET') {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { description: 'old' } }); } };
    }
    return { ok: true, status: 204, async text() { return ''; } };
  };
  try {
    const changed = await syncModDescription('https://api.nexusmods.com/v3', 'secret', '9856949944430', '[b]new[/b]');
    assert.equal(changed, true);
    const patch = calls.find((c) => c.options.method === 'PATCH');
    assert.ok(patch);
    assert.equal(patch.url, 'https://api.nexusmods.com/v3/mods/9856949944430');
    assert.equal(patch.options.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(patch.options.body), { description: '[b]new[/b]' });
  } finally { global.fetch = originalFetch; }
});

test('syncModDescription skips PATCH when rendered description is unchanged', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return { ok: true, status: 200, async text() { return JSON.stringify({ data: { description: 'same' } }); } };
  };
  try {
    const changed = await syncModDescription('https://api.nexusmods.com/v3', 'secret', 'id', 'same');
    assert.equal(changed, false);
    assert.equal(calls.filter((c) => c.options.method === 'PATCH').length, 0);
  } finally { global.fetch = originalFetch; }
});

test('writeStickyPostReminder writes the release post BBCode to the step summary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-sticky-'));
  const summaryPath = path.join(dir, 'summary.md');
  const original = process.env.GITHUB_STEP_SUMMARY;
  process.env.GITHUB_STEP_SUMMARY = summaryPath;
  try {
    const result = writeStickyPostReminder({
      bbcode: '[heading]Vortex Fallout 76 2.6.4 released[/heading]',
      version: '2.6.4',
      gameDomain: 'site',
      modId: '110',
    });
    assert.deepEqual(result, { posted: false, summaryPath });
    const summary = fs.readFileSync(summaryPath, 'utf8');
    assert.match(summary, /### Release post for 2\.6\.4 \(sticky\)/);
    assert.match(summary, /https:\/\/www\.nexusmods\.com\/site\/mods\/110\?tab=posts/);
    assert.match(summary, /```text\n\[heading\]Vortex Fallout 76 2\.6\.4 released\[\/heading\]\n```/);
  } finally {
    if (original === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeStickyPostReminder refuses an empty post', () => {
  assert.throws(
    () => writeStickyPostReminder({ bbcode: '  ', version: '2.6.4', gameDomain: 'site', modId: '110' }),
    /sticky post body is empty/,
  );
});

async function withUploadServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}/upload`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('putUpload sends the headers the presigned URL signs', async () => {
  const seen = {};
  await withUploadServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.method = req.method;
      seen.headers = req.headers;
      seen.body = body;
      res.end();
    });
  }, (url) => putUpload(url, Buffer.from('zip-bytes'), {
    filename: 'Vortex_Fallout76-2.6.3.zip',
    md5Base64Value: 'wkxyRPvlwOZvp7Cn8uDyBg==',
  }));

  assert.strictEqual(seen.method, 'PUT');
  assert.strictEqual(seen.headers['content-type'], 'application/octet-stream');
  assert.strictEqual(seen.headers['content-disposition'], 'attachment; filename="Vortex_Fallout76-2.6.3.zip"');
  assert.strictEqual(seen.headers['content-md5'], 'wkxyRPvlwOZvp7Cn8uDyBg==');
  assert.strictEqual(seen.body, 'zip-bytes');
});

test('putUpload reports the storage error when the upload is rejected', async () => {
  await withUploadServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(403, { 'Content-Type': 'application/xml' });
      res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>');
    });
  }, async (url) => {
    await assert.rejects(
      () => putUpload(url, Buffer.from('x'), { filename: 'a.zip', md5Base64Value: 'x' }),
      /upload PUT failed \(403\)[\s\S]*SignatureDoesNotMatch/,
    );
  });
});
