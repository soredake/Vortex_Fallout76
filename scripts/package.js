'use strict';

// Builds the archive that ships, so a build can be dropped into Vortex (Extensions
// tab or %appdata%\Vortex\plugins) before a tag exists.
//
// Run with `npm run package`. The release workflow runs the same script and uploads
// its output, so FILES below is the only list of what ships: anything the extension
// loads at runtime must be listed here, or the packaged build breaks where the
// repository does not.

const fs = require('node:fs');
const path = require('node:path');

const { createZip } = require('./zip');

const FILES = ['index.js', 'info.json', 'assets', 'LICENSE', 'README.md', 'lib'];

const repoRoot = path.join(__dirname, '..');
const { version } = require(path.join(repoRoot, 'info.json'));

if (!version) {
  console.error('info.json has no version; refusing to build a package without one.');
  process.exit(1);
}

const missing = FILES.filter((file) => !fs.existsSync(path.join(repoRoot, file)));
if (missing.length) {
  console.error(`Missing files that must ship: ${missing.join(', ')}`);
  process.exit(1);
}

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

const distDir = path.join(repoRoot, 'dist');
const archivePath = path.join(distDir, `Vortex_Fallout76-${version}.zip`);
fs.mkdirSync(distDir, { recursive: true });

const entries = FILES.flatMap((file) => collect(file));
const archive = createZip(entries);
fs.writeFileSync(archivePath, archive);

console.log(`Built ${path.relative(repoRoot, archivePath)}: ${entries.length} files, `
  + `${(archive.length / 1024).toFixed(1)} KiB`);
console.log('Install it in Vortex: Extensions tab, drop zone, then restart Vortex.');
