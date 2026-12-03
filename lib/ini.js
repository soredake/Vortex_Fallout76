'use strict';

const { fs, log } = require('vortex-api');

const { CUSTOM_INI_PATH, INI_DIRECTORY } = require('./game');
const { notify } = require('./notify');

// Minimal Fallout76Custom.ini. bInvalidateOlderFiles=1 is what makes loose files
// and the archives listed in sResourceArchive2List load at all, so a freshly
// created file must include it.
const DEFAULT_CUSTOM_INI = [
  '[Archive]',
  'sResourceArchive2List=',
  'sResourceDataDirsFinal=STRINGS\\',
  'bInvalidateOlderFiles=1',
  '',
].join('\n');

/**
 * Makes sure My Games/Fallout 76 and Fallout76Custom.ini exist.
 *
 * Resolves to true when the INI is usable, false when it could not be created or
 * read. Callers use that to decide whether refreshing the archive list makes
 * sense; a failure here always ends in a user-visible notification.
 */
async function ensureCustomINI(api) {
  try {
    await fs.ensureDirAsync(INI_DIRECTORY);
  } catch (err) {
    log('error', 'Error creating the Fallout 76 documents folder', err);
    notify(api, {
      id: 'fallout76-ini-folder-error',
      type: 'error',
      title: 'Could not create My Games\\Fallout 76',
      message: `${err.code ? err.code + ' - ' : ''}${err.message}`,
    });
    return false;
  }

  try {
    await fs.statAsync(CUSTOM_INI_PATH);
    return true;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log('error', 'Error reading Fallout76Custom.ini', err);
      notify(api, {
        id: 'fallout76-ini-error',
        type: 'error',
        title: 'Error reading Fallout76Custom.ini',
        message: `${err.code ? err.code + ' - ' : ''}${err.message}`,
      });
      return false;
    }
  }

  try {
    await fs.writeFileAsync(CUSTOM_INI_PATH, DEFAULT_CUSTOM_INI);
    log('info', 'Created Fallout76Custom.ini with default archive settings');
    return true;
  } catch (err) {
    log('error', 'Could not create Fallout76Custom.ini', err);
    notify(api, {
      id: 'fallout76-ini-create-error',
      type: 'error',
      title: 'Could not create Fallout76Custom.ini',
      message: `${err.code ? err.code + ' - ' : ''}${err.message}`,
    });
    return false;
  }
}

module.exports = { DEFAULT_CUSTOM_INI, ensureCustomINI };
