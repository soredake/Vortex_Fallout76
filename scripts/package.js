'use strict';

// Builds the archive that ships, so a build can be dropped into Vortex (Extensions
// tab or %appdata%\Vortex\plugins) before a tag exists.
//
// Run with `npm run package`. The release workflow runs the same script and uploads
// its output, so FILES below is the only list of what ships: anything the extension
// loads at runtime must be listed here, or the packaged build breaks where the
// repository does not.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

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

const distDir = path.join(repoRoot, 'dist');
const archivePath = path.join(distDir, `Vortex_Fallout76-${version}.zip`);
fs.mkdirSync(distDir, { recursive: true });
// Both archivers update an existing archive rather than replacing it, so an entry
// left over from an earlier build would survive; start from nothing.
fs.rmSync(archivePath, { force: true });

/**
 * `zip` is what the release workflow uses, so prefer it for a byte-comparable
 * build. Windows ships no zip binary by default but does ship PowerShell, whose
 * Compress-Archive produces the same layout.
 */
function createArchive() {
  const zip = spawnSync('zip', ['-r', archivePath, ...FILES], {
    cwd: repoRoot,
    stdio: 'inherit',
  });

  if (!zip.error) return zip.status === 0;

  if (zip.error.code !== 'ENOENT') {
    console.error(`Could not run zip: ${zip.error.message}`);
    return false;
  }

  if (process.platform !== 'win32') {
    console.error('`zip` is not installed and there is no fallback on this platform.');
    return false;
  }

  const list = FILES.map((file) => `'${file}'`).join(',');
  const script = `Compress-Archive -Path ${list} -DestinationPath '${archivePath}' -Force`;
  const powershell = spawnSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { cwd: repoRoot, stdio: 'inherit' });

  if (powershell.error) {
    console.error(`Could not run PowerShell: ${powershell.error.message}`);
    return false;
  }
  return powershell.status === 0;
}

if (!createArchive()) {
  // Remove a possibly truncated file, so this run leaves a usable archive or none.
  // (A pre-flight failure exits before the old archive is deleted, deliberately
  // keeping the last good build.)
  fs.rmSync(archivePath, { force: true });
  console.error('Packaging failed.');
  process.exit(1);
}

const { size } = fs.statSync(archivePath);
console.log(`Built ${path.relative(repoRoot, archivePath)} (${(size / 1024).toFixed(1)} KiB)`);
console.log('Install it in Vortex: Extensions tab, drop zone, then restart Vortex.');
