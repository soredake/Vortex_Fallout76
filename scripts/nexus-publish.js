'use strict';

/**
 * Publish the packaged Vortex extension zip to Nexus Mods and post the matching
 * changelog entry. Dependency-free (Node built-ins only) so it runs in release CI
 * and locally without npm install.
 *
 * Required env: NEXUS_API_KEY, NEXUS_GAME_DOMAIN, NEXUS_MOD_ID, NEXUS_VERSION,
 *   NEXUS_ARCHIVE (path to zip).
 * Optional: NEXUS_FILE_ID (mod file id to attach version to; auto-detected when
 *   omitted), NEXUS_BASE_URL (default https://api.nexusmods.com), NEXUS_DRY_RUN=1,
 *   NEXUS_COMMENT_THREAD_ID (posts/sticky release comment id; required to post
 *   a stickied release post), NEXUS_DESCRIPTION_MARKDOWN|NEXUS_DESCRIPTION_PATH
 *   or NEXUS_SYNC_DESCRIPTION=1 (opt-in description sync), NEXUS_POST_TEMPLATE|
 *   NEXUS_POST_TEMPLATE_PATH, NEXUS_DOWNLOAD_URL, NEXUS_SKIP_DESCRIPTION=1,
 *   NEXUS_SKIP_STICKY_POST=1.
 *
 * Behaviour:
 * - Resolves the game-scoped mod to its unique Nexus mod id, then auto-detects
 *   the target mod file when NEXUS_FILE_ID not set.
 * - Idempotent: if the version already exists on the target mod file, skips
 *   upload and can still sync description/sticky post.
 * - Uploads single-part (<=100MiB) via /uploads, finalises, polls until available,
 *   creates mod file version as main + primary + update_mod_version; previous
 *   versions are kept, not archived.
 * - Posts changelog entry converted from CHANGELOG.md markdown to Nexus BBCode.
 * - Optionally syncs mod description (BBCode) when explicitly configured.
 * - Optionally creates and pins a release comment (sticky post) via GraphQL v2.
 * - Never logs secrets.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_BASE = 'https://api.nexusmods.com';

function fail(message) {
  throw new Error(message);
}

function log(msg) {
  console.log(`[nexus-publish] ${msg}`);
}

function readEnv(name, { required = false, fallback = '' } = {}) {
  const v = process.env[name];
  if ((v === undefined || v === '') && required) fail(`missing required env ${name}`);
  return v === undefined || v === '' ? fallback : v;
}

function normalizeNewlines(text) {
  return String(text).replace(/\r\n/g, '\n');
}

function extractChangelogSection(changelogText, version) {
  const text = normalizeNewlines(changelogText);
  const lines = text.split('\n');
  const header = `## [${version}]`;
  const start = lines.findIndex((line) => line.startsWith(header));
  if (start === -1) fail(`CHANGELOG.md has no changelog entry for version ${version}`);
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('## [')) break;
    body.push(lines[i]);
  }
  while (body.length && body[0].trim() === '') body.shift();
  while (body.length && body[body.length - 1].trim() === '') body.pop();
  const out = body.join('\n').trim();
  if (!out) fail(`CHANGELOG.md entry for ${version} is empty`);
  return out;
}

function escapeBbcodeText(text) {
  // Escape brackets so raw text cannot inject BBCode tags.
  return String(text).replace(/\[/g, '(').replace(/\]/g, ')');
}

function convertInlineMarkdown(text) {
  let out = String(text);
  const tokens = [];
  const tok = (replacement) => {
    const token = `@@BB${tokens.length}@@`;
    tokens.push(replacement);
    return token;
  };

  // code spans first
  out = out.replace(/`([^`]+)`/g, (_m, code) => tok(`[font=Courier New]${escapeBbcodeText(code)}[/font]`));
  // images ![alt](url) -> [img]url[/img]
  out = out.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (_m, _alt, url) => tok(`[img]${url}[/img]`));
  // links [text](url)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label, url) => tok(`[url=${url}]${escapeBbcodeText(label)}[/url]`));
  // bold then italic (simple, conservative)
  out = out.replace(/\*\*([^*\n]+)\*\*/g, (_m, t) => tok(`[b]${escapeBbcodeText(t)}[/b]`));
  out = out.replace(/__([^_\n]+)__/g, (_m, t) => tok(`[b]${escapeBbcodeText(t)}[/b]`));
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, (_m, pre, t) => `${pre}${tok(`[i]${escapeBbcodeText(t)}[/i]`)}`);
  out = out.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, (_m, pre, t) => `${pre}${tok(`[i]${escapeBbcodeText(t)}[/i]`)}`);

  // Escape any remaining raw brackets so user text cannot inject BBCode.
  out = escapeBbcodeText(out);
  out = out.replace(/@@BB(\d+)@@/g, (_m, i) => tokens[Number(i)] || '');
  return out;
}

function markdownToNexusBbcode(markdown) {
  const lines = normalizeNewlines(markdown).split('\n');
  const out = [];
  let inList = false;
  let listType = null; // 'ul' | 'ol'
  const closeList = () => {
    if (inList) {
      out.push('[/list]');
      inList = false;
      listType = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeList();
      const text = convertInlineMarkdown(heading[2].trim());
      out.push(`[heading]${text}[/heading]`);
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      if (!inList || listType !== 'ul') { closeList(); out.push('[list]'); inList = true; listType = 'ul'; }
      out.push(`[*] ${convertInlineMarkdown(bullet[1].trim())}`);
      continue;
    }
    const numbered = line.match(/^\s*\d+\.\s+(.*)$/);
    if (numbered) {
      if (!inList || listType !== 'ol') { closeList(); out.push('[list=1]'); inList = true; listType = 'ol'; }
      out.push(`[*] ${convertInlineMarkdown(numbered[1].trim())}`);
      continue;
    }
    if (line.trim() === '') {
      closeList();
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    closeList();
    out.push(convertInlineMarkdown(line.trim()));
  }
  closeList();
  // collapse excessive blank lines
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function renderTemplate(template, values) {
  let out = String(template || '');
  for (const [key, value] of Object.entries(values || {})) {
    out = out.split(`{{${key}}}`).join(String(value == null ? '' : value));
  }
  return out;
}

function renderStickyPost({
  template = '',
  name = 'Vortex Fallout 76',
  version = '',
  releaseNotes = '',
  downloadUrl = '',
} = {}) {
  const source = renderTemplate(template, {
    name,
    version,
    release_notes: releaseNotes,
    download_url: downloadUrl,
    mod_url: downloadUrl.replace(/\?tab=files$/, ''),
  });
  const bbcode = markdownToNexusBbcode(source);
  if (!bbcode) fail('converted sticky post is empty');
  return bbcode;
}

function renderReleaseContent({
  descriptionMarkdown = '',
  postTemplate = '',
  name = 'Vortex Fallout 76',
  version = '',
  releaseNotes = '',
  downloadUrl = '',
} = {}) {
  const description = markdownToNexusBbcode(descriptionMarkdown);
  if (!description) fail('converted mod description is empty');
  const stickyPost = renderStickyPost({ template: postTemplate, name, version, releaseNotes, downloadUrl });
  return { description, stickyPost };
}

function normalizeBaseUrl(baseUrl) {
  const raw = String(baseUrl || '').trim() || 'https://api.nexusmods.com';
  const withoutSlash = raw.replace(/\/+$/, '');
  const base = withoutSlash === 'https://api.nexusmods.com' ? `${withoutSlash}/v3` : withoutSlash;
  return base.endsWith('/v3') ? base : `${base}/v3`;
}

function md5Base64(buffer) {
  return crypto.createHash('md5').update(buffer).digest('base64');
}

function md5Hex(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

async function apiFetch(baseUrl, apiKey, route, options = {}) {
  const url = route.startsWith('http')
    ? route
    : new URL(route.replace(/^\//, ''), baseUrl.replace(/\/?$/, '') + '/').toString();
  const headers = Object.assign({
    apikey: apiKey,
    Accept: 'application/json',
  }, options.headers || {});
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (_e) { data = text; }
  }
  if (!res.ok) {
    const detail = typeof data === 'string' ? data : JSON.stringify(data);
    const err = new Error(`${options.method || 'GET'} ${route} failed (${res.status}): ${detail}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function resolveModReference(baseUrl, apiKey, gameDomain, modId) {
  const route = `/games/${encodeURIComponent(gameDomain)}/mods/${encodeURIComponent(modId)}`;
  const data = await apiFetch(baseUrl, apiKey, route);
  const mod = data && data.data;
  if (!mod || !mod.id) fail(`Nexus Mods response for ${gameDomain}/mods/${modId} has no mod id`);
  return {
    id: String(mod.id),
    gameScopedId: String(mod.game_scoped_id || modId),
    name: String(mod.name || ''),
    description: typeof mod.description === 'string' ? mod.description : '',
    raw: mod,
  };
}

async function syncModDescription(baseUrl, apiKey, modId, description) {
  const rendered = String(description || '');
  if (!rendered.trim()) fail('mod description is empty');
  const currentResponse = await apiFetch(baseUrl, apiKey, `/mods/${encodeURIComponent(modId)}`);
  const current = currentResponse && currentResponse.data && currentResponse.data.description;
  if (current === rendered) return false;
  await apiFetch(baseUrl, apiKey, `/mods/${encodeURIComponent(modId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ description: rendered }),
  });
  return true;
}

function graphqlErrorMessage(errors) {
  return (Array.isArray(errors) ? errors : [])
    .map((err) => (err && err.message) || String(err))
    .join('; ');
}

async function graphqlFetch(baseUrl, apiKey, operation, query, variables) {
  const url = new URL(baseUrl);
  const graphqlUrl = `${url.origin}/v2/graphql`;
  const response = await apiFetch(baseUrl, apiKey, graphqlUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const errors = response && response.errors;
  if (Array.isArray(errors) && errors.length) {
    throw new Error(`${operation} failed: ${graphqlErrorMessage(errors)}`);
  }
  return response || {};
}

async function listThreadComments(baseUrl, apiKey, commentThreadId) {
  const threadId = String(commentThreadId || '');
  if (!threadId) return [];
  const nodes = [];
  let after = null;
  for (let page = 0; page < 10; page += 1) {
    const response = await graphqlFetch(baseUrl, apiKey, 'commentThread', `
      query commentThread($commentThreadId: ID!, $after: String) {
        commentThread(commentThreadId: $commentThreadId) {
          id
          comments(first: 50, after: $after) {
            nodes { id body isPinned }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    `, { commentThreadId: threadId, after });
    const thread = response && response.data && response.data.commentThread;
    if (!thread) return nodes;
    const comments = thread.comments;
    nodes.push(...((comments && comments.nodes) || []));
    const pageInfo = comments && comments.pageInfo;
    if (!pageInfo || !pageInfo.hasNextPage || !pageInfo.endCursor) break;
    after = pageInfo.endCursor;
  }
  return nodes;
}

async function findExistingReleaseComment(baseUrl, apiKey, commentThreadId, version) {
  const threadId = String(commentThreadId || '');
  if (!threadId) return null;
  const marker = `Vortex Fallout 76 ${version} released`;
  const nodes = await listThreadComments(baseUrl, apiKey, threadId);
  const found = nodes.find((node) => node && typeof node.body === 'string' && node.body.includes(marker));
  if (found) return { commentId: String(found.id), isPinned: !!found.isPinned };
  return null;
}

function isReleaseComment(body, excludeVersion = '') {
  const text = String(body || '');
  const match = text.match(/Vortex Fallout 76 ([^\s\]]+) released/);
  if (!match) return false;
  return excludeVersion ? match[1] !== excludeVersion : true;
}

async function unpinPreviousReleaseComments(baseUrl, apiKey, commentThreadId, version) {
  const nodes = await listThreadComments(baseUrl, apiKey, commentThreadId);
  const targets = nodes.filter((node) => node && node.isPinned && isReleaseComment(node.body, version));
  const unpinned = [];
  for (const node of targets) {
    try {
      await graphqlFetch(baseUrl, apiKey, 'unpinComment', `
        mutation unpinComment($commentId: ID!) {
          unpinComment(commentId: $commentId) {
            comment { id isPinned }
          }
        }
      `, { commentId: String(node.id) });
      unpinned.push(String(node.id));
    } catch (err) {
      log(`could not unpin previous release sticky ${node.id}: ${(err && err.message) || String(err)}`);
    }
  }
  return unpinned;
}

async function addStickyPost(baseUrl, apiKey, commentThreadId, body, { version = '' } = {}) {
  const threadId = String(commentThreadId || '');
  const postBody = String(body || '');
  if (!threadId) fail('missing commentThreadId for sticky post');
  if (!postBody.trim()) fail('sticky post body is empty');

  if (version) {
    const existing = await findExistingReleaseComment(baseUrl, apiKey, threadId, version);
    if (existing) {
      if (existing.isPinned) {
        const unpinned = await unpinPreviousReleaseComments(baseUrl, apiKey, threadId, version);
        return { commentId: existing.commentId, skipped: true, reason: 'already-posted', unpinned };
      }
      await graphqlFetch(baseUrl, apiKey, 'pinComment', `
        mutation pinComment($commentId: ID!) {
          pinComment(commentId: $commentId) {
            comment { id isPinned }
          }
        }
      `, { commentId: existing.commentId });
      const unpinned = await unpinPreviousReleaseComments(baseUrl, apiKey, threadId, version);
      return { commentId: existing.commentId, skipped: true, reason: 'already-posted-pinned-now', unpinned };
    }
  }

  const created = await graphqlFetch(baseUrl, apiKey, 'createComment', `
    mutation createComment($commentThreadId: ID!, $body: String!) {
      createComment(commentThreadId: $commentThreadId, body: $body) {
        comment { id }
      }
    }
  `, { commentThreadId: threadId, body: postBody });
  const commentId = created && created.data && created.data.createComment
    && created.data.createComment.comment && created.data.createComment.comment.id;
  if (!commentId) fail('createComment failed: response has no comment id; no sticky post was pinned');
  const commentIdString = String(commentId);

  try {
    await graphqlFetch(baseUrl, apiKey, 'pinComment', `
      mutation pinComment($commentId: ID!) {
        pinComment(commentId: $commentId) {
          comment { id isPinned }
        }
      }
    `, { commentId: commentIdString });
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    throw new Error(`created comment ${commentIdString}; pinComment failed: ${message.replace(/^pinComment failed:\s*/, '')}`);
  }
  const unpinned = version ? await unpinPreviousReleaseComments(baseUrl, apiKey, threadId, version) : [];
  return { commentId: commentIdString, skipped: false, unpinned };
}

async function getModFiles(baseUrl, apiKey, modId) {
  const data = await apiFetch(baseUrl, apiKey, `/mods/${encodeURIComponent(modId)}/files`);
  return (data && data.data && data.data.mod_files) || [];
}

async function getModFileVersions(baseUrl, apiKey, fileId) {
  const data = await apiFetch(baseUrl, apiKey, `/mod-files/${encodeURIComponent(fileId)}/versions`);
  return (data && data.data && data.data.versions) || [];
}

function describeModFiles(modFiles) {
  return modFiles.map((f) => `${f.id}${f.name ? ` (${f.name})` : ''}`).join(', ');
}

function pickMainFile(modFiles) {
  const files = Array.isArray(modFiles) ? modFiles : [];
  const active = files.filter((f) => f && f.is_active);
  // Common case: one active file container.
  if (active.length === 1) return active[0];
  if (files.length === 1) return files[0];
  if (active.length === 0 && files.length === 0) return null;
  return null;
}

async function resolveTargetFileId({ baseUrl, apiKey, modId, explicitFileId }) {
  if (explicitFileId) {
    log(`using explicit mod file id ${explicitFileId}`);
    return String(explicitFileId);
  }
  const files = await getModFiles(baseUrl, apiKey, modId);
  if (!files.length) fail(`mod ${modId} has no mod files; cannot auto-detect target (set NEXUS_FILE_ID)`);
  const picked = pickMainFile(files);
  if (picked) {
    log(`auto-detected mod file id ${picked.id}${picked.name ? ` (${picked.name})` : ''}`);
    return String(picked.id);
  }

  // Ambiguous: try to find the file container that owns a primary active version.
  const active = files.filter((f) => f && f.is_active);
  const candidates = active.length ? active : files;
  const primaryOwners = [];
  for (const file of candidates) {
    const versions = await getModFileVersions(baseUrl, apiKey, file.id);
    const hasPrimary = versions.some((v) => v && v.is_primary && v.category !== 'archived' && v.category !== 'removed');
    if (hasPrimary) primaryOwners.push(file);
  }
  if (primaryOwners.length === 1) {
    const f = primaryOwners[0];
    log(`auto-detected mod file id ${f.id} by primary version${f.name ? ` (${f.name})` : ''}`);
    return String(f.id);
  }

  fail(`could not auto-detect a unique mod file (candidates: ${describeModFiles(candidates) || 'none'}); set NEXUS_FILE_ID`);
}

async function findExistingVersion(baseUrl, apiKey, fileId, version) {
  const versions = await getModFileVersions(baseUrl, apiKey, fileId);
  return versions.find((v) => String(v.version) === String(version)) || null;
}

async function createSinglePartUpload(baseUrl, apiKey, { filename, sizeBytes, md5HexValue }) {
  const body = {
    size_bytes: sizeBytes,
    filename,
    md5: md5HexValue,
  };
  const data = await apiFetch(baseUrl, apiKey, '/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = data && data.data;
  if (!payload || !payload.id || !payload.presigned_url) fail('upload creation response missing id/presigned_url');
  return payload;
}

async function putUpload(presignedUrl, buffer, { filename, md5Base64Value }) {
  // The presigned URL signs content-disposition, content-md5 and content-type,
  // so the PUT has to carry exactly the values the session was created with or
  // storage rejects it with SignatureDoesNotMatch. Nexus's own client signs
  // `application/octet-stream` for every upload (Vortex: nexus-api-v3
  // uploadHeaders.ts), so this must not be empty or omitted.
  const res = await fetch(presignedUrl, {
    method: 'PUT',
    headers: {
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-MD5': md5Base64Value,
      'Content-Type': 'application/octet-stream',
    },
    body: buffer,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`upload PUT failed (${res.status}): ${text}`);
  }
}

async function finaliseUpload(baseUrl, apiKey, uploadId) {
  const data = await apiFetch(baseUrl, apiKey, `/uploads/${encodeURIComponent(uploadId)}/finalise`, {
    method: 'POST',
  });
  return data && data.data;
}

async function getUpload(baseUrl, apiKey, uploadId) {
  const data = await apiFetch(baseUrl, apiKey, `/uploads/${encodeURIComponent(uploadId)}`);
  return data && data.data;
}

async function waitForAvailable(baseUrl, apiKey, uploadId, { timeoutMs = 120000, intervalMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const upload = await getUpload(baseUrl, apiKey, uploadId);
    const state = upload && upload.state;
    if (state === 'available') return upload;
    if (state && state !== 'created') fail(`upload ${uploadId} entered unexpected state ${state}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  fail(`upload ${uploadId} did not become available within ${timeoutMs}ms`);
}

async function createModFileVersion(baseUrl, apiKey, fileId, payload) {
  const data = await apiFetch(baseUrl, apiKey, `/mod-files/${encodeURIComponent(fileId)}/versions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return data && data.data;
}

async function addChangelog(baseUrl, apiKey, modId, { version, changelog }) {
  const data = await apiFetch(baseUrl, apiKey, `/mods/${encodeURIComponent(modId)}/changelogs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, changelog }),
  });
  return data && data.data;
}

function resolveDescriptionSource(opts = {}) {
  const explicit = opts.descriptionMarkdown || readEnv('NEXUS_DESCRIPTION_MARKDOWN');
  if (explicit) return String(explicit);
  const filePath = opts.descriptionPath || readEnv('NEXUS_DESCRIPTION_PATH');
  if (filePath) {
    if (!fs.existsSync(filePath)) fail(`description file not found: ${filePath}`);
    return fs.readFileSync(filePath, 'utf8');
  }
  // Description sync is opt-in: overwriting a hand-maintained Nexus page is
  // destructive, so only read README when explicitly requested.
  const syncReadme = (opts.syncDescriptionFromReadme != null)
    ? opts.syncDescriptionFromReadme
    : readEnv('NEXUS_SYNC_DESCRIPTION') === '1';
  if (syncReadme) {
    const readmePath = opts.readmePath || path.join(process.cwd(), 'README.md');
    if (fs.existsSync(readmePath)) return fs.readFileSync(readmePath, 'utf8');
  }
  return '';
}

function resolvePostTemplate(opts = {}) {
  const explicit = opts.postTemplate || readEnv('NEXUS_POST_TEMPLATE');
  if (explicit) return String(explicit);
  const filePath = opts.postTemplatePath || readEnv('NEXUS_POST_TEMPLATE_PATH');
  if (filePath) {
    if (!fs.existsSync(filePath)) fail(`post template file not found: ${filePath}`);
    return fs.readFileSync(filePath, 'utf8');
  }
  return [
    '# {{name}} {{version}} released',
    '',
    '{{release_notes}}',
    '',
    '[Download on Nexus Mods]({{download_url}})',
  ].join('\n');
}

function resolveDownloadUrl({ gameDomain, modId, version }) {
  const explicit = readEnv('NEXUS_DOWNLOAD_URL');
  if (explicit) return explicit;
  return `https://www.nexusmods.com/${encodeURIComponent(gameDomain)}/mods/${encodeURIComponent(modId)}?tab=files`;
}

function validateVersion(version) {
  if (!/^[a-zA-Z0-9.-]+$/.test(version) || version.length > 50) {
    fail(`version "${version}" is not valid for Nexus (max 50, [a-zA-Z0-9.-]+)`);
  }
}

function validateName(name) {
  if (!/^[a-zA-Z0-9 _'().-]+$/.test(name) || name.length > 50 || name.length === 0) {
    fail(`file version name "${name}" is not valid for Nexus (max 50, [a-zA-Z0-9 _'().-]+)`);
  }
}

async function publish(opts = {}) {
  const baseUrl = (opts.baseUrl || readEnv('NEXUS_BASE_URL', { fallback: DEFAULT_BASE })).replace(/\/$/, '');
  const apiKey = opts.apiKey || readEnv('NEXUS_API_KEY', { required: true });
  const gameDomain = opts.gameDomain || readEnv('NEXUS_GAME_DOMAIN', { required: true });
  const requestedModId = String(opts.modId || readEnv('NEXUS_MOD_ID', { required: true }));
  const version = String(opts.version || readEnv('NEXUS_VERSION', { required: true }));
  const archivePath = opts.archivePath || readEnv('NEXUS_ARCHIVE', { required: true });
  const explicitFileId = opts.fileId || readEnv('NEXUS_FILE_ID');
  const dryRun = opts.dryRun != null ? opts.dryRun : readEnv('NEXUS_DRY_RUN') === '1';
  const changelogPath = opts.changelogPath || path.join(process.cwd(), 'CHANGELOG.md');
  const descriptionMarkdown = resolveDescriptionSource(opts);
  const skipDescription = opts.skipDescription != null
    ? opts.skipDescription
    : readEnv('NEXUS_SKIP_DESCRIPTION') === '1' || !descriptionMarkdown;
  const skipStickyPost = opts.skipStickyPost != null ? opts.skipStickyPost : readEnv('NEXUS_SKIP_STICKY_POST') === '1';
  const commentThreadId = opts.commentThreadId || readEnv('NEXUS_COMMENT_THREAD_ID');

  validateVersion(version);

  if (!fs.existsSync(archivePath)) fail(`archive not found: ${archivePath}`);
  const buffer = fs.readFileSync(archivePath);
  const sizeBytes = buffer.length;
  const maxSingle = 100 * 1024 * 1024;
  if (sizeBytes > maxSingle) {
    fail(`archive is ${sizeBytes} bytes, exceeds single-part upload limit ${maxSingle}; multipart not implemented`);
  }

  const changelogText = fs.readFileSync(changelogPath, 'utf8');
  const section = extractChangelogSection(changelogText, version);
  const bbcode = markdownToNexusBbcode(section);
  if (!bbcode) fail('converted changelog is empty');

  const postTemplate = resolvePostTemplate(opts);
  const downloadUrl = resolveDownloadUrl({ gameDomain, modId: requestedModId, version });
  const releaseContent = renderReleaseContent({
    descriptionMarkdown: descriptionMarkdown || `# Vortex Fallout 76\n\n${section}`,
    postTemplate,
    name: 'Vortex Fallout 76',
    version,
    releaseNotes: section,
    downloadUrl,
  });

  const baseV3 = normalizeBaseUrl(baseUrl);
  const mod = await resolveModReference(baseV3, apiKey, gameDomain, requestedModId);
  log(`resolved mod ${gameDomain}/${requestedModId} -> unique mod id ${mod.id}${mod.name ? ` (${mod.name})` : ''}`);

  const fileId = await resolveTargetFileId({ baseUrl: baseV3, apiKey, modId: mod.id, explicitFileId });
  const existing = await findExistingVersion(baseV3, apiKey, fileId, version);
  if (existing) {
    log(`version ${version} already exists on mod file ${fileId} (version id ${existing.id}); publishing sticky post/description only`);
    let descriptionUpdated = false;
    let stickyPosted = null;
    if (!skipDescription) {
      descriptionUpdated = dryRun ? false : await syncModDescription(baseV3, apiKey, mod.id, releaseContent.description);
      log(dryRun ? 'dry run enabled; skipping description sync' : (descriptionUpdated ? 'mod description updated' : 'mod description unchanged'));
    } else {
      log('description sync skipped');
    }
    if (!skipStickyPost) {
      if (!commentThreadId) {
        log('no NEXUS_COMMENT_THREAD_ID configured; skipping sticky post (release file already exists)');
      } else if (dryRun) {
        log('dry run enabled; skipping sticky post');
      } else {
        stickyPosted = await addStickyPost(baseV3, apiKey, commentThreadId, releaseContent.stickyPost, { version });
        log(stickyPosted.skipped
          ? `sticky post already exists for ${version}: comment ${stickyPosted.commentId} (${stickyPosted.reason})`
          : `sticky post created and pinned: comment ${stickyPosted.commentId}`);
      }
    }
    return { skipped: true, reason: 'version-exists', fileId, versionId: existing.id, descriptionUpdated, stickyPost: stickyPosted };
  }

  const filename = path.basename(archivePath);
  const name = `Vortex Fallout 76 ${version}`;
  validateName(name);
  const md5HexValue = md5Hex(buffer);
  const md5Base64Value = md5Base64(buffer);

  log(`publishing ${filename} (${sizeBytes} bytes) to ${gameDomain}/mod ${mod.gameScopedId} (unique ${mod.id}) file ${fileId} as version ${version}`);
  log(`changelog: ${bbcode.length} chars (BBCode) from CHANGELOG.md [${version}]`);
  log(`description/sticky post prepared (${releaseContent.description.length}/${releaseContent.stickyPost.length} BBCode chars)`);

  if (dryRun) {
    log('dry run enabled; skipping upload/create/post');
    return { skipped: true, reason: 'dry-run', fileId, modUniqueId: mod.id };
  }

  const upload = await createSinglePartUpload(baseV3, apiKey, { filename, sizeBytes, md5HexValue });
  log(`upload created: ${upload.id}`);
  await putUpload(upload.presigned_url, buffer, { filename, md5Base64Value });
  log('upload bytes sent');
  await finaliseUpload(baseV3, apiKey, upload.id);
  log('upload finalised; waiting for availability');
  await waitForAvailable(baseV3, apiKey, upload.id);
  log('upload available');

  const created = await createModFileVersion(baseV3, apiKey, fileId, {
    upload_id: upload.id,
    name,
    version,
    file_category: 'main',
    description: `Vortex Fallout 76 ${version}`.slice(0, 255),
    primary_mod_manager_download: true,
    allow_mod_manager_download: true,
    show_requirements_pop_up: false,
    update_mod_version: true,
    archive_existing_file: false,
  });
  const versionId = created && created.version && created.version.id;
  log(`mod file version created${versionId ? `: ${versionId}` : ''} (main/primary; mod version updated; previous versions kept for download)`);

  await addChangelog(baseV3, apiKey, mod.id, { version, changelog: bbcode });
  log(`changelog posted for ${version}`);

  let descriptionUpdated = false;
  if (!skipDescription) {
    descriptionUpdated = await syncModDescription(baseV3, apiKey, mod.id, releaseContent.description);
    log(descriptionUpdated ? 'mod description updated' : 'mod description unchanged');
  } else {
    log('description sync skipped');
  }

  let stickyPosted = null;
  if (!skipStickyPost) {
    if (!commentThreadId) {
      log('NEXUS_COMMENT_THREAD_ID not set; skipping sticky post (file upload/version/changelog/description completed)');
    } else {
      stickyPosted = await addStickyPost(baseV3, apiKey, commentThreadId, releaseContent.stickyPost, { version });
      log(stickyPosted.skipped
        ? `sticky post already exists for ${version}: comment ${stickyPosted.commentId} (${stickyPosted.reason})`
        : `sticky post created and pinned: comment ${stickyPosted.commentId}`);
    }
  } else {
    log('sticky post skipped');
  }

  return { skipped: false, fileId, versionId, uploadId: upload.id, modUniqueId: mod.id, descriptionUpdated, stickyPost: stickyPosted };
}

module.exports = {
  extractChangelogSection,
  markdownToNexusBbcode,
  convertInlineMarkdown,
  escapeBbcodeText,
  renderTemplate,
  renderStickyPost,
  renderReleaseContent,
  normalizeBaseUrl,
  resolveModReference,
  syncModDescription,
  addStickyPost,
  isReleaseComment,
  pickMainFile,
  findExistingVersion,
  resolveTargetFileId,
  putUpload,
  publish,
};

async function main() {
  try {
    const result = await publish();
    if (result && result.skipped) {
      log(`done (${result.reason})`);
    } else {
      log('done');
    }
  } catch (err) {
    console.error(`[nexus-publish] error: ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}
