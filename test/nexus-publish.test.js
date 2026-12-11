'use strict';

const {
  extractChangelogSection,
  markdownToNexusBbcode,
  renderStickyPost,
  renderTemplate,
  resolveModReference,
  syncModDescription,
  addStickyPost,
  isReleaseComment,
  normalizeBaseUrl,
  renderReleaseContent,
  putUpload,
} = require('../scripts/nexus-publish');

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

test('addStickyPost creates and pins a comment with rendered BBCode', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const request = JSON.parse(options.body);
    if (request.query.includes('createComment')) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { createComment: { comment: { id: '99' } } } }); } };
    }
    return { ok: true, status: 200, async text() { return JSON.stringify({ data: { pinComment: { comment: { id: '99', isPinned: true } } } }); } };
  };
  try {
    const result = await addStickyPost('https://api.nexusmods.com/v3', 'secret', '12345', '[b]Release[/b]');
    assert.deepEqual(result, { commentId: '99', skipped: false, unpinned: [] });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.nexusmods.com/v2/graphql');
    assert.equal(calls[0].options.headers.apikey, 'secret');
    const create = JSON.parse(calls[0].options.body);
    assert.match(create.query, /mutation/);
    assert.match(create.query, /createComment/);
    assert.deepEqual(create.variables, { commentThreadId: '12345', body: '[b]Release[/b]' });
    const pin = JSON.parse(calls[1].options.body);
    assert.match(pin.query, /pinComment/);
    assert.deepEqual(pin.variables, { commentId: '99' });
  } finally { global.fetch = originalFetch; }
});

test('addStickyPost unpins previous release stickies but keeps other pins', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const threadNodes = [
    { id: '10', body: '[heading]Vortex Fallout 76 2.6.3 released[/heading]\n[list][*] Old[/list]', isPinned: true },
    { id: '7', body: 'Hello! I have taken over the development of this mod.', isPinned: true },
  ];
  let threadCalls = 0;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const request = JSON.parse(options.body);
    if (request.query.includes('mutation createComment')) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { createComment: { comment: { id: '99' } } } }); } };
    }
    if (request.query.includes('unpinComment')) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { unpinComment: { comment: { id: '10', isPinned: false } } } }); } };
    }
    if (request.query.includes('pinComment')) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { pinComment: { comment: { id: '99', isPinned: true } } } }); } };
    }
    threadCalls += 1;
    const nodes = threadCalls === 1
      ? threadNodes
      : [...threadNodes, { id: '99', body: '[heading]Vortex Fallout 76 2.6.4 released[/heading]', isPinned: true }];
    return { ok: true, status: 200, async text() { return JSON.stringify({ data: { commentThread: { id: '12345', comments: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } }); } };
  };
  try {
    const result = await addStickyPost('https://api.nexusmods.com/v3', 'secret', '12345', '[heading]Vortex Fallout 76 2.6.4 released[/heading]', { version: '2.6.4' });
    assert.deepEqual(result, { commentId: '99', skipped: false, unpinned: ['10'] });
    const unpins = calls.map((c) => JSON.parse(c.options.body)).filter((r) => r.query.includes('unpinComment'));
    assert.equal(unpins.length, 1);
    assert.deepEqual(unpins[0].variables, { commentId: '10' });
  } finally { global.fetch = originalFetch; }
});

test('addStickyPost pins an existing release comment and unpins the one before it', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  let threadCalls = 0;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const request = JSON.parse(options.body);
    if (request.query.includes('mutation createComment')) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { createComment: { comment: { id: '50' } } } }); } };
    }
    if (request.query.includes('unpinComment')) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { unpinComment: { comment: { id: '49', isPinned: false } } } }); } };
    }
    if (request.query.includes('pinComment')) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { pinComment: { comment: { id: '50', isPinned: true } } } }); } };
    }
    threadCalls += 1;
    const nodes = threadCalls === 1
      ? [{ id: '50', body: 'Vortex Fallout 76 2.6.4 released', isPinned: false }]
      : [
        { id: '50', body: 'Vortex Fallout 76 2.6.4 released', isPinned: true },
        { id: '49', body: 'Vortex Fallout 76 2.6.3 released', isPinned: true },
      ];
    return { ok: true, status: 200, async text() { return JSON.stringify({ data: { commentThread: { id: '1', comments: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } }); } };
  };
  try {
    const result = await addStickyPost('https://api.nexusmods.com/v3', 'secret', '12345', '[b]body[/b]', { version: '2.6.4' });
    assert.equal(result.commentId, '50');
    assert.equal(result.reason, 'already-posted-pinned-now');
    assert.deepEqual(result.unpinned, ['49']);
    assert.ok(!calls.some((c) => JSON.parse(c.options.body).query.includes('createComment')));
  } finally { global.fetch = originalFetch; }
});

test('isReleaseComment matches only generated release headers', () => {
  assert.equal(isReleaseComment('[heading]Vortex Fallout 76 2.6.4 released[/heading]'), true);
  assert.equal(isReleaseComment('Hello! I have taken over the development.'), false);
  assert.equal(isReleaseComment('[heading]Vortex Fallout 76 2.6.3 released[/heading]', '2.6.3'), false);
  assert.equal(isReleaseComment('[heading]Vortex Fallout 76 2.6.3 released[/heading]', '2.6.4'), true);
});

test('addStickyPost surfaces GraphQL errors instead of treating HTTP 200 as success', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    async text() { return JSON.stringify({ errors: [{ message: 'not allowed' }], data: null }); },
  });
  try {
    await assert.rejects(
      () => addStickyPost('https://api.nexusmods.com/v3', 'secret', '12345', 'body'),
      /createComment failed.*not allowed/i,
    );
  } finally { global.fetch = originalFetch; }
});

test('addStickyPost reports created comment id if pinning fails', async () => {
  let call = 0;
  const originalFetch = global.fetch;
  global.fetch = async () => {
    call += 1;
    if (call === 1) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ data: { createComment: { comment: { id: '99' } } } }); } };
    }
    return { ok: true, status: 200, async text() { return JSON.stringify({ errors: [{ message: 'no' }], data: null }); } };
  };
  try {
    await assert.rejects(
      () => addStickyPost('https://api.nexusmods.com/v3', 'secret', '12345', 'body'),
      /comment 99.*pin.*no/i,
    );
  } finally { global.fetch = originalFetch; }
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
