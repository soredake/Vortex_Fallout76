'use strict';

// The record of the last manual check in Vortex, and the rule that says when it has
// gone stale.
//
// No test in this repository can start Vortex (see docs/verifying-in-vortex.md), so a
// release needs a record of the last commit that was checked by hand. A change to the
// extension's runtime after that commit makes the record useless, and `scripts/release.js`
// refuses to release until a new check is recorded.

const fs = require('node:fs');
const path = require('node:path');

const RECORD_PATH = path.join('docs', 'vortex-check.md');

// The files whose change invalidates a hand check: what Vortex runs. Docs, tests and
// release scripts do not change that.
const RUNTIME_PATHS = ['lib', 'index.js'];

/** The commit and date in a record file, or undefined when it has no commit. */
function parseRecord(text) {
  const content = String(text || '');
  const commit = /^-\s*Commit:\s*([0-9a-f]{7,40})\s*$/mi.exec(content);
  if (commit === null) return undefined;

  const date = /^-\s*Date:\s*(\S+)\s*$/mi.exec(content);
  return { commit: commit[1].toLowerCase(), date: date === null ? undefined : date[1] };
}

/** The changed paths that belong to the extension runtime. */
function runtimeChanges(changedFiles) {
  return (changedFiles || []).filter((file) => {
    const normalized = String(file).replace(/\\/g, '/');
    return normalized === 'index.js' || normalized.startsWith('lib/');
  });
}

function staleMessage(changed) {
  return 'the extension runtime changed after the last manual check in Vortex '
    + `(${changed.join(', ')}). Run docs/verifying-in-vortex.md, then `
    + '`npm run record:vortex` to record it.';
}

/**
 * undefined when the recorded check covers HEAD, or the reason it does not.
 *
 * `git` is a function that runs git in the repository and throws on a failed command,
 * so this module stays free of process handling and can be tested without one.
 */
function checkRecord(repoRoot, git) {
  let text;
  try {
    text = fs.readFileSync(path.join(repoRoot, RECORD_PATH), 'utf8');
  } catch (err) {
    return 'no manual check in Vortex is recorded. Run docs/verifying-in-vortex.md, '
      + 'then `npm run record:vortex`.';
  }

  const record = parseRecord(text);
  if (record === undefined) {
    return `${RECORD_PATH} has no "- Commit: <sha>" line. Record a check with `
      + '`npm run record:vortex`.';
  }

  try {
    git(['merge-base', '--is-ancestor', record.commit, 'HEAD']);
  } catch (err) {
    return `the recorded Vortex check (${record.commit}) is not in this history. `
      + 'Run docs/verifying-in-vortex.md, then `npm run record:vortex`.';
  }

  const changed = git(['diff', '--name-only', `${record.commit}..HEAD`], { capture: true })
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const runtime = runtimeChanges(changed);

  return runtime.length === 0 ? undefined : staleMessage(runtime);
}

module.exports = {
  RECORD_PATH,
  RUNTIME_PATHS,
  parseRecord,
  runtimeChanges,
  staleMessage,
  checkRecord,
};
