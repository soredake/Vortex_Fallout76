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

// Folder next to the INI holding the .ini files of a mod that is being replaced.
// Vortex undeploys the old mod before it installs the new archive, which deletes
// the deployed .ini the user has been editing, so those files are copied here
// first and the installer puts them back.
const INI_RESCUE_DIR = 'ini-rescue';

// Mod type for DLL proxies and injectors, which deploy into the game folder itself
// rather than Data/. Registered in index.js; not Vortex's core `dinput` type so the
// extension does not depend on that extension staying enabled.
const MOD_TYPE_ROOT = 'fallout76-root';

// Version that introduced that type. Mods installed before it are `Data/` mods even
// when they ship a DLL, so `migrateDllMods` repairs them on the first start after
// updating to it. The gate is only reachable if a release declares this version.
const DLL_MOD_VERSION = '2.5.0';

// Settings key behind the "remove disabled mod archives" toggle.
const SETTING_REMOVE_DISABLED = 'removeDisabledArchives';

// Settings key behind the "keep .ini changes on update" toggle.
const SETTING_KEEP_INI_ON_UPDATE = 'keepIniOnUpdate';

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

function iniRescueDirectory() {
  return path.join(iniDirectory(), INI_RESCUE_DIR);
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
  DLL_MOD_VERSION,
  INI_RESCUE_DIR,
  MOD_TYPE_ROOT,
  SETTING_REMOVE_DISABLED,
  SETTING_KEEP_INI_ON_UPDATE,
  STANDARD_DATA_DIRS,
  iniDirectory,
  customIniPath,
  archiveOrderPath,
  iniRescueDirectory,
  TOOLS,
};
