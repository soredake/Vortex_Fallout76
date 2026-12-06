'use strict';

// Builds the archive that ships, so a build can be dropped into Vortex (Extensions
// tab or %appdata%\Vortex\plugins) before a tag exists.
//
// Run with `npm run package`. The release workflow runs the same script and uploads
// its output, so FILES and SKIP below are the only list of what ships: anything the
// extension loads at runtime must be listed here, or the packaged build breaks where
// the repository does not. `node scripts/package.js --list` prints the file names instead,
// which the CI package check compares against the built archive.

const fs = require('node:fs');
const path = require('node:path');

const { createZip } = require('./zip');

const FILES = ['index.js', 'info.json', 'assets', 'LICENSE', 'README.md', 'lib'];

// Development-only files inside a shipped folder: the vendored input list is read by
// `npm run build:vendor` and the staleness test, and nothing the extension loads at
// runtime reads it.
const SKIP = new Set(['lib/vendor/ba2-toolkit.inputs.json']);

const repoRoot = path.join(__dirname, '..');

/**
 * Expands one FILES entry into `{ name, data }` records.
 *
 * Directory contents are sorted so the archive is byte-identical between runs and
 * platforms; readdir order is not guaranteed anywhere.
 */
function collect(relative) {
  const absolute = path.join(repoRoot, relative);

  if (fs.statSync(absolute).isFile()) {
    return [{ name: relative, data: fs.readFileSync(absolute) }];
  }

  return fs.readdirSync(absolute).sort()
    .flatMap((child) => collect(`${relative}/${child}`));
}

/** The files the archive ships, sorted by name. */
function collectShippedFiles() {
  return FILES
    .flatMap((file) => collect(file))
    .filter((entry) => !SKIP.has(entry.name))
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

function build() {
  const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'info.json'), 'utf8'));
  if (!version) {
    console.error('info.json has no version; refusing to build a package without one.');
    process.exit(1);
  }

  const missing = FILES.filter((file) => !fs.existsSync(path.join(repoRoot, file)));
  if (missing.length) {
    console.error(`Missing files that must ship: ${missing.join(', ')}`);
    process.exit(1);
  }

  const distDir = path.join(repoRoot, 'dist');
  const archivePath = path.join(distDir, `Vortex_Fallout76-${version}.zip`);
  fs.mkdirSync(distDir, { recursive: true });

  const entries = collectShippedFiles();
  const archive = createZip(entries);
  fs.writeFileSync(archivePath, archive);

  console.log(`Built ${path.relative(repoRoot, archivePath)}: ${entries.length} files, `
    + `${(archive.length / 1024).toFixed(1)} KiB`);
  console.log('Install it in Vortex: Extensions tab, drop zone, then restart Vortex.');
}

if (require.main === module) {
  if (process.argv.includes('--list')) {
    for (const entry of collectShippedFiles()) console.log(entry.name);
  } else {
    build();
  }
}

module.exports = { FILES, SKIP, collectShippedFiles, build };
