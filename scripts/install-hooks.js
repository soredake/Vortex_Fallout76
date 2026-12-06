'use strict';

// `npm install` runs this through the prepare script: point git at the committed
// hooks so a commit runs the release gates locally. A tree that is not a git
// checkout (a tarball, a CI image without .git) is left alone, and an existing
// core.hooksPath is respected rather than overwritten.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const hooksPath = '.githooks';

function git(args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

if (!fs.existsSync(path.join(root, '.git'))) {
  process.exit(0);
}

let current;
try {
  current = git(['config', '--get', 'core.hooksPath']);
} catch {
  current = '';
}

if (current === hooksPath) {
  process.exit(0);
}

if (current !== '') {
  console.warn(`hooks: core.hooksPath is already "${current}", leaving it alone`);
  process.exit(0);
}

try {
  git(['config', 'core.hooksPath', hooksPath]);
  console.log(`hooks: core.hooksPath set to "${hooksPath}"`);
} catch (err) {
  console.warn(`hooks: could not set core.hooksPath (${err.message.split('\n')[0]})`);
}
