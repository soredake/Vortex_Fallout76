'use strict';

// Cuts a release in this repository.
//
// A version is released when its `v<x.y.z>` tag exists (see AGENTS.md, "Releases"), and
// the release workflow turns that tag into a GitHub release, so the tag is the only thing
// that has to be created by hand. This script does the whole move in one command:
//
//   1. checks the tree is clean, `info.json` has a version newer than the newest tag and
//      that version has no tag yet;
//   2. runs the same gates CI runs — `npm test` and a rebuild of the vendored bundle —
//      so a tag never points at a tree that would fail them;
//   3. turns `## [Unreleased]` in CHANGELOG.md into `## [x.y.z] - <today>` and commits it;
//   4. creates the tag, pushes the branch and the tag, then waits for the release run;
//   5. fast-forwards the branch to origin, so the next change starts from what shipped.
//
// Usage: `npm run release [-- --dry-run] [-- --yes] [-- --check]`.
// `--check` runs the release gates and stops before releasing.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { checkRecord } = require('./vortex-check.js');

const repoRoot = path.join(__dirname, '..');
process.chdir(repoRoot);

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const assumeYes = args.includes('--yes');

function run(command, commandArgs, { capture = false, shell = false } = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    shell,
    stdio: capture ? 'pipe' : 'inherit',
  });
  if (result.error) {
    throw new Error(`${command} could not be started: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = capture ? (result.stderr || result.stdout || '').trim() : '';
    throw new Error(`${command} ${commandArgs.join(' ')} failed${detail ? `: ${detail}` : ''}`);
  }
  return capture ? result.stdout.trim() : '';
}

const git = (gitArgs, options) => run('git', gitArgs, options);
// npm and gh are .cmd shims on Windows, which a plain spawn cannot execute.
const npm = (npmArgs) => run('npm', npmArgs, { shell: process.platform === 'win32' });
const gh = (ghArgs, options) => run('gh', ghArgs, { shell: process.platform === 'win32', ...options });

function fail(message) {
  console.error(`\nrelease: ${message}`);
  process.exit(1);
}

function plan(message) {
  console.log(`${dryRun ? 'would' : 'will'} ${message}`);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Whether `left` is a higher dotted version than `right`. */
function isNewer(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

function changelogWithRelease(text, version, date) {
  const lines = text.split('\n');
  const start = lines.indexOf('## [Unreleased]');
  if (start === -1) fail('CHANGELOG.md has no "## [Unreleased]" heading');

  const end = lines.findIndex((line, index) => index > start && line.startsWith('## ['));
  const block = lines.slice(start + 1, end === -1 ? lines.length : end);
  if (!block.some((line) => line.startsWith('- '))) {
    fail('the "## [Unreleased]" section has no entries, so there is nothing to release');
  }

  lines[start] = `## [${version}] - ${date}`;
  return lines.join('\n');
}

async function confirm(question) {
  if (assumeYes) return;
  if (!process.stdin.isTTY) fail('not a terminal; pass --yes to release without a prompt');

  const readline = require('node:readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log('release: nothing was done');
    process.exit(1);
  }
}

/** The checks CI runs before a release may publish: tests must pass and the committed
 *  bundle must be exactly what rebuilding it produces. Building first means the tests
 *  exercise the bundle that is about to be committed, and a change to vendored source
 *  regenerates it rather than failing the staleness check on the previous one.
 *
 * The manual check in Vortex is a gate too: no test here can start Vortex, so a release
 * needs a record that the runtime in this commit was looked at by hand. */
function runGates() {
  console.log('release: running the gates');
  npm(['run', 'build:vendor']);
  npm(['test']);
  git(['diff', '--exit-code', '--', 'lib/vendor']);

  const recordProblem = checkRecord(repoRoot, git);
  if (recordProblem !== undefined) fail(recordProblem);
}

/** The release run for a commit, or undefined while GitHub has not created it yet. */
function releaseRunId(sha) {
  const runs = JSON.parse(gh(['run', 'list', '--workflow', 'release.yml', '--limit', '10',
    '--json', 'databaseId,headSha'], { capture: true }) || '[]');
  const match = runs.find((entry) => entry.headSha === sha);
  return match === undefined ? undefined : match.databaseId;
}

async function waitForRun(sha) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    let id;
    try {
      id = releaseRunId(sha);
    } catch (err) {
      console.warn(`release: could not ask gh about the release run: ${err.message}`);
      return undefined;
    }
    if (id !== undefined) return id;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  return undefined;
}

/**
 * Pushes the release commit and its tag, then waits for the workflow, and finally
 * brings the local branch up to date with origin.
 *
 * A failed tag push no longer strands the tag locally: the next run finds the commit
 * and tag at HEAD, takes the same path, and pushes them.
 */
async function publish(version, branch) {
  git(['push', 'origin', branch]);
  try {
    git(['push', 'origin', `v${version}`]);
  } catch (err) {
    console.log(`\nrelease: the branch is pushed, the tag is not: ${err.message}`);
    console.log(`Fix the problem and push the tag with \`git push origin v${version}\`, `
      + 'or rerun `npm run release` to finish the same release.');
    process.exit(1);
  }

  const sha = git(['rev-parse', 'HEAD'], { capture: true });
  const runId = await waitForRun(sha);
  try {
    if (runId === undefined) {
      console.log(`\nrelease: pushed v${version}. The release workflow has not shown up yet;`
        + ' follow it with `gh run list --workflow release.yml`');
    } else {
      gh(['run', 'watch', String(runId), '--exit-status']);
      const url = gh(['release', 'view', `v${version}`, '--json', 'url', '-q', '.url'],
        { capture: true });
      console.log(`\nrelease: published ${url}`);
    }
  } finally {
    // The branch and tag are pushed even when the workflow fails, so the checkout is
    // kept current either way.
    pull(branch);
  }
}

/**
 * Fast-forwards the local branch after the release, so the next piece of work starts from
 * what origin has. A diverged branch is reported rather than merged: the release already
 * happened, and a merge commit here would bury the release commit under local work.
 */
function pull(branch) {
  try {
    git(['pull', '--no-rebase', '--ff-only', 'origin', branch]);
  } catch (err) {
    console.log(`\nrelease: the release is done, but ${branch} could not be fast-forwarded`
      + ` to origin: ${err.message}`);
  }
}

async function main() {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('npm run release [-- --dry-run] [-- --yes] [-- --check]');
    return;
  }

  const version = readJson('info.json').version;
  if (!/^\d+\.\d+\.\d+$/.test(String(version))) {
    fail(`info.json version "${version}" is not a plain x.y.z version`);
  }

  const dirty = git(['status', '--porcelain'], { capture: true });
  if (dirty !== '') fail(`the working tree is not clean, so a release commit would mix in other work:\n${dirty}`);

  const branch = git(['branch', '--show-current'], { capture: true });
  if (branch === '') fail('HEAD is detached; check out the branch you want to release from');

  // Tags are what "released" means here, so decide against the remote's tags, not a stale
  // local view.
  git(['fetch', '--quiet', '--tags', 'origin']);

  // A previous run may have committed and tagged but failed to push (a rejected tag
  // push, a dropped connection). That state is the release already, not work in the
  // tree, so finish it instead of refusing the rerun.
  const headSubject = git(['log', '-1', '--pretty=%s'], { capture: true });
  const localTag = git(['tag', '--list', `v${version}`], { capture: true });
  if (localTag !== '' && headSubject === `release: ${version}`) {
    console.log(`\nrelease: ${version} is already committed and tagged at HEAD; finishing the push.`);
    if (dryRun) {
      console.log('\nrelease: --dry-run, nothing was changed');
      return;
    }
    await confirm(`Push the existing release commit and tag v${version}?`);
    await publish(version, branch);
    return;
  }
  const newestTag = git(['tag', '--list', 'v*', '--sort=-v:refname'], { capture: true }).split('\n')[0];
  if (newestTag !== '' && !isNewer(version, newestTag.slice(1))) {
    fail(`info.json says ${version} but the newest tag is ${newestTag}; bump info.json first`);
  }
  if (git(['tag', '--list', `v${version}`], { capture: true }) !== '') {
    fail(`tag v${version} already exists`);
  }

  const changelog = fs.readFileSync('CHANGELOG.md', 'utf8');
  if (changelog.includes(`## [${version}]`)) {
    fail(`CHANGELOG.md already has a section for ${version}`);
  }

  if (args.includes('--check')) {
    runGates();
    console.log('release: --check passed; not releasing');
    return;
  }

  const date = new Date().toISOString().slice(0, 10);
  const updated = changelogWithRelease(changelog, version, date);

  console.log(`\nReleasing ${version} from ${branch} as v${version} (${date}).`);
  plan(`run the tests and rebuild lib/vendor, failing on any diff`);
  plan(`move "## [Unreleased]" to "## [${version}] - ${date}" and commit it as "release: ${version}"`);
  plan(`tag the commit v${version} and push ${branch} and the tag to origin`);
  plan('wait for the release workflow to publish the artifact');
  plan(`fast-forward ${branch} to origin afterwards`);

  if (dryRun) {
    console.log('\nrelease: --dry-run, nothing was changed');
    return;
  }

  await confirm(`Release ${version} and push tag v${version}?`);

  runGates();

  fs.writeFileSync('CHANGELOG.md', updated, 'utf8');
  git(['add', 'CHANGELOG.md']);
  git(['commit', '-m', `release: ${version}`]);
  git(['tag', `v${version}`]);

  await publish(version, branch);
}

module.exports = { changelogWithRelease, isNewer };

if (require.main === module) {
  main().catch((err) => {
    console.error(`\nrelease: ${err.message}`);
    process.exit(1);
  });
}
