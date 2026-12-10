'use strict';

/**
 * Publish the packaged Vortex extension zip to Nexus Mods and post the matching
 * changelog entry. Dependency-free (Node built-ins only) so it runs in release CI
 * and locally without npm install.
 *
 * Required env: NEXUS_API_KEY, NEXUS_GAME_DOMAIN, NEXUS_MOD_ID, NEXUS_VERSION,
 *   NEXUS_ARCHIVE (path to zip).
 * Optional: NEXUS_FILE_ID (mod file id to attach version to; auto-detected when
 *   omitted), NEXUS_BASE_URL (default https://api.nexusmods.com), NEXUS_DRY_RUN=1.
 *
 * Behaviour:
 * - Auto-detects target mod file when NEXUS_FILE_ID not set (active main file;
 *   fails clearly if ambiguous).
 * - Idempotent: if the version already exists on the target mod file, exits 0.
 * - Uploads single-part (<=100MiB) via /uploads, finalises, polls until available,
 *   creates mod file version as main + primary + update_mod_version + archive_existing.
 * - Posts changelog entry converted from CHANGELOG.md markdown to Nexus BBCode.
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

function md5Base64(buffer) {
  return crypto.createHash('md5').update(buffer).digest('base64');
}

function md5Hex(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

async function apiFetch(baseUrl, apiKey, route, options = {}) {
  const url = route.startsWith('http') ? route : `${baseUrl}${route}`;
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
  const res = await fetch(presignedUrl, {
    method: 'PUT',
    headers: {
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-MD5': md5Base64Value,
      'Content-Length': String(buffer.length),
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
  const modId = String(opts.modId || readEnv('NEXUS_MOD_ID', { required: true }));
  const version = String(opts.version || readEnv('NEXUS_VERSION', { required: true }));
  const archivePath = opts.archivePath || readEnv('NEXUS_ARCHIVE', { required: true });
  const explicitFileId = opts.fileId || readEnv('NEXUS_FILE_ID');
  const dryRun = opts.dryRun != null ? opts.dryRun : readEnv('NEXUS_DRY_RUN') === '1';
  const changelogPath = opts.changelogPath || path.join(process.cwd(), 'CHANGELOG.md');

  validateVersion(version);
  if (gameDomain !== 'fallout76') {
    log(`warning: game domain is "${gameDomain}" (expected fallout76 for this repo)`);
  }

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

  const fileId = await resolveTargetFileId({ baseUrl, apiKey, modId, explicitFileId });
  const existing = await findExistingVersion(baseUrl, apiKey, fileId, version);
  if (existing) {
    log(`version ${version} already exists on mod file ${fileId} (version id ${existing.id}); nothing to do`);
    return { skipped: true, reason: 'version-exists', fileId, versionId: existing.id };
  }

  const filename = path.basename(archivePath);
  const name = `Vortex Fallout 76 ${version}`;
  validateName(name);
  const md5HexValue = md5Hex(buffer);
  const md5Base64Value = md5Base64(buffer);

  log(`publishing ${filename} (${sizeBytes} bytes) to mod ${modId} file ${fileId} as version ${version}`);
  log(`changelog: ${bbcode.length} chars (BBCode) from CHANGELOG.md [${version}]`);

  if (dryRun) {
    log('dry run enabled; skipping upload/create/post');
    return { skipped: true, reason: 'dry-run', fileId };
  }

  const upload = await createSinglePartUpload(baseUrl, apiKey, { filename, sizeBytes, md5HexValue });
  log(`upload created: ${upload.id}`);
  await putUpload(upload.presigned_url, buffer, { filename, md5Base64Value });
  log('upload bytes sent');
  await finaliseUpload(baseUrl, apiKey, upload.id);
  log('upload finalised; waiting for availability');
  await waitForAvailable(baseUrl, apiKey, upload.id);
  log('upload available');

  const created = await createModFileVersion(baseUrl, apiKey, fileId, {
    upload_id: upload.id,
    name,
    version,
    file_category: 'main',
    description: `Vortex Fallout 76 ${version}`.slice(0, 255),
    primary_mod_manager_download: true,
    allow_mod_manager_download: true,
    show_requirements_pop_up: false,
    update_mod_version: true,
    archive_existing_file: true,
  });
  const versionId = created && created.version && created.version.id;
  log(`mod file version created${versionId ? `: ${versionId}` : ''}`);

  await addChangelog(baseUrl, apiKey, modId, { version, changelog: bbcode });
  log(`changelog posted for ${version}`);

  return { skipped: false, fileId, versionId, uploadId: upload.id };
}

module.exports = {
  extractChangelogSection,
  markdownToNexusBbcode,
  convertInlineMarkdown,
  escapeBbcodeText,
  pickMainFile,
  findExistingVersion,
  resolveTargetFileId,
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
