'use strict';

// Constants shared by every module in this extension. Fallout 76 is a Windows
// game, so the INI location is resolved from Vortex's Documents path rather than
// from the game install.
const path = require('path');
const { util } = require('vortex-api');

const GAME_ID = 'fallout76';
const STEAM_APP_ID = '1151340';
const XBOX_ID = 'BethesdaSoftworks.Fallout76-PC';
const ARCHIVE_EXT = '.ba2';

// The INI Vortex maintains inside My Games/Fallout 76.
const FALLOUT76_CUSTOM_INI = 'Fallout76Custom.ini';

// User-editable load order for sResourceArchive2List, kept next to that INI.
const ARCHIVE_ORDER_FILE = 'mod-order.txt';

// Settings key behind the "remove disabled mod archives" toggle.
const SETTING_REMOVE_DISABLED = 'removeDisabledArchives';

// Subfolders of Data/ whose files must keep their subfolder structure on install.
// A top-level folder with any other name is either a wrapper folder to strip or a
// mod-specific runtime folder (e.g. XSCAL) that must be kept.
const STANDARD_DATA_DIRS = [
  'interface', 'meshes', 'music', 'scripts', 'sound',
  'strings', 'textures', 'materials', 'programs', 'video', 'vis'
];

/**
 * Resolved per call, not at load time: the Documents folder can differ between
 * Vortex installs, and tests point it at a temporary directory.
 */
function iniDirectory() {
  return path.join(util.getVortexPath('documents'), 'My Games', 'Fallout 76');
}

function customIniPath() {
  return path.join(iniDirectory(), FALLOUT76_CUSTOM_INI);
}

function archiveOrderPath() {
  return path.join(iniDirectory(), ARCHIVE_ORDER_FILE);
}

const TOOLS = [
  {
    id: 'FO76Edit',
    name: 'FO76Edit',
    logo: path.join('assets', 'fo76edit.png'),
    executable: () => 'FO76Edit.exe',
    requiredFiles: []
  }
];

module.exports = {
  GAME_ID,
  STEAM_APP_ID,
  XBOX_ID,
  ARCHIVE_EXT,
  ARCHIVE_ORDER_FILE,
  SETTING_REMOVE_DISABLED,
  STANDARD_DATA_DIRS,
  iniDirectory,
  customIniPath,
  archiveOrderPath,
  TOOLS,
};
