'use strict';

const React = require('react');
const { connect } = require('react-redux');
const { Toggle, util } = require('vortex-api');

const {
  GAME_ID,
  SETTING_HUDMODLOADER_PRUNED,
  SETTING_KEEP_INI_ON_UPDATE,
  SETTING_REMOVE_DISABLED,
  SETTING_SHORTEN_ARCHIVES,
  SETTING_UNIMAP_PRUNED,
  SET_HUDMODLOADER_PRUNED,
  SET_UNIMAP_PRUNED,
} = require('./game');

const SET_REMOVE_DISABLED_ARCHIVES = 'FO76_SET_REMOVE_DISABLED_ARCHIVES';
const SET_KEEP_INI_ON_UPDATE = 'FO76_SET_KEEP_INI_ON_UPDATE';
const SET_SHORTEN_ARCHIVES = 'FO76_SET_SHORTEN_ARCHIVES';

// Vortex expects an IReducerSpec ({ reducers, defaults }), not a classic
// (state, action) reducer function: a plain function is silently ignored, which
// made the settings toggle appear dead.
const settingsReducer = {
  reducers: {
    [SET_REMOVE_DISABLED_ARCHIVES]: (state, payload) =>
      util.setSafe(state, [SETTING_REMOVE_DISABLED], payload),
    [SET_KEEP_INI_ON_UPDATE]: (state, payload) =>
      util.setSafe(state, [SETTING_KEEP_INI_ON_UPDATE], payload),
    [SET_SHORTEN_ARCHIVES]: (state, payload) =>
      util.setSafe(state, [SETTING_SHORTEN_ARCHIVES], payload),
    // Names of uninstalled HUD mods, so a deployment that restores HUDModLoader's
    // own hudmodloader.ini cannot bring them back (see lib/hudmodloader.js).
    [SET_HUDMODLOADER_PRUNED]: (state, payload) =>
      util.setSafe(state, [SETTING_HUDMODLOADER_PRUNED], payload),
    // Map books of uninstalled UniMap mods, so a deployment that restores
    // UniMap's own UniMapConfig.xml cannot bring them back (see lib/unimap.js).
    [SET_UNIMAP_PRUNED]: (state, payload) =>
      util.setSafe(state, [SETTING_UNIMAP_PRUNED], payload),
  },
  defaults: {
    [SETTING_REMOVE_DISABLED]: true,
    [SETTING_KEEP_INI_ON_UPDATE]: true,
    [SETTING_SHORTEN_ARCHIVES]: true,
    [SETTING_HUDMODLOADER_PRUNED]: [],
    [SETTING_UNIMAP_PRUNED]: [],
  },
};

function SettingsBase({
  removeDisabledArchives,
  shortenArchives,
  keepIniOnUpdate,
  onToggleRemoveDisabled,
  onToggleShortenArchives,
  onToggleKeepIni,
}) {
  return React.createElement('div', { style: { overflow: 'auto', padding: '15px 0' } },
    React.createElement(Toggle, {
      checked: removeDisabledArchives,
      onToggle: onToggleRemoveDisabled,
    }, 'Remove disabled mod archives from INI'),
    React.createElement('p', { style: { marginTop: '5px' } },
      'When enabled, .ba2 archives from disabled or uninstalled mods are removed from ',
      React.createElement('code', null, 'sResourceArchive2List'),
      ' in the platform custom INI, and so is any entry you added to that list by hand ',
      '(enabled mods are always added again). When disabled, only archives from enabled ',
      'mods are added, and every existing entry in the INI is preserved.'
    ),
    React.createElement('div', { style: { marginTop: '10px' } },
      React.createElement(Toggle, {
        checked: shortenArchives,
        onToggle: onToggleShortenArchives,
      }, 'Shorten sResourceArchive2List when it is too long'),
      React.createElement('p', { style: { marginTop: '5px' } },
        'The game stops reading the archive list after 255 characters, so mods whose ',
        React.createElement('code', null, '.ba2'),
        ' sits at the end of the list never load. When enabled and the list is longer ',
        'than that, Vortex hardlinks every archive to a very short name like 0.ba2 in ',
        'the same Data folder and writes the short names to the INI instead, so nothing ',
        'is deleted and the list stays under the limit. Note that with an extremely large ',
        'number of mods, even short names can still exceed 255 characters. When disabled, ',
        'the list is left exactly as it is and long archives may not load.'
      )
    ),
    React.createElement('div', { style: { marginTop: '20px' } },
      React.createElement(Toggle, {
        checked: keepIniOnUpdate,
        onToggle: onToggleKeepIni,
      }, 'Keep config changes when a mod is updated'),
      React.createElement('p', { style: { marginTop: '5px' } },
        'When enabled, updating a mod leaves the .ini files and UniMapConfig.xml you ',
        'already have in the game folder alone, so your edits survive the update. ',
        'Reinstalling a mod still puts the mod\'s own files back. When disabled, a mod ',
        'update always overwrites them.'
      )
    )
  );
}

function mapStateToProps(state) {
  return {
    removeDisabledArchives: util.getSafe(state,
      ['settings', GAME_ID, SETTING_REMOVE_DISABLED], true),
    shortenArchives: util.getSafe(state,
      ['settings', GAME_ID, SETTING_SHORTEN_ARCHIVES], true),
    keepIniOnUpdate: util.getSafe(state,
      ['settings', GAME_ID, SETTING_KEEP_INI_ON_UPDATE], true),
  };
}

function mapDispatchToProps(dispatch) {
  return {
    onToggleRemoveDisabled: (enabled) => dispatch({
      type: SET_REMOVE_DISABLED_ARCHIVES, payload: enabled
    }),
    onToggleShortenArchives: (enabled) => dispatch({
      type: SET_SHORTEN_ARCHIVES, payload: enabled
    }),
    onToggleKeepIni: (enabled) => dispatch({
      type: SET_KEEP_INI_ON_UPDATE, payload: enabled
    }),
  };
}

const Settings = connect(mapStateToProps, mapDispatchToProps)(SettingsBase);

module.exports = {
  Settings,
  settingsReducer,
  SET_REMOVE_DISABLED_ARCHIVES,
  SET_KEEP_INI_ON_UPDATE,
  SET_SHORTEN_ARCHIVES,
  SET_HUDMODLOADER_PRUNED,
  SET_UNIMAP_PRUNED,
};
