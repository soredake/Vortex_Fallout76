'use strict';

// Records that the manual check in docs/verifying-in-vortex.md passed for HEAD.
//
// Run it after the check, not before: the record is about one commit, so the working
// tree has to be clean or the record would name a commit that was never checked.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { RECORD_PATH } = require('./vortex-check.js');

const repoRoot = path.join(__dirname, '..');
process.chdir(repoRoot);

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    const detail = (result.stderr || '').trim();
    console.error(`record-vortex-check: git ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`);
    process.exit(1);
  }
  return result.stdout.trim();
}

const dirty = git(['status', '--porcelain']);
if (dirty !== '') {
  console.error('record-vortex-check: the working tree is not clean, so there is no '
    + `commit to record:\n${dirty}`);
  process.exit(1);
}

const commit = git(['rev-parse', 'HEAD']);
const date = new Date().toISOString().slice(0, 10);

const text = [
  '# The last manual check in Vortex',
  '',
  'Written by `npm run record:vortex` after the matrix in',
  '[verifying-in-vortex.md](verifying-in-vortex.md) passed. A release needs a record',
  'for a commit that is still in the history, and no change to `lib/` or `index.js`',
  'after it.',
  '',
  `- Commit: ${commit}`,
  `- Date: ${date}`,
  '',
].join('\n');

fs.mkdirSync(path.dirname(RECORD_PATH), { recursive: true });
fs.writeFileSync(RECORD_PATH, text, 'utf8');
console.log(`record-vortex-check: recorded ${commit.slice(0, 12)} (${date}) in ${RECORD_PATH}`);
