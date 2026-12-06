'use strict';

const React = require('react');
const { connect } = require('react-redux');
const { Toggle, util } = require('vortex-api');

const {
  GAME_ID,
  SETTING_HUDMODLOADER_PRUNED,
  SETTING_KEEP_INI_ON_UPDATE,
  SETTING_REMOVE_DISABLED,
  SETTING_UNIMAP_PRUNED,
  SET_HUDMODLOADER_PRUNED,
  SET_UNIMAP_PRUNED,
} = require('./game');

const SET_REMOVE_DISABLED_ARCHIVES = 'FO76_SET_REMOVE_DISABLED_ARCHIVES';
const SET_KEEP_INI_ON_UPDATE = 'FO76_SET_KEEP_INI_ON_UPDATE';

// Vortex expects an IReducerSpec ({ reducers, defaults }), not a classic
// (state, action) reducer function: a plain function is silently ignored, which
// made the settings toggle appear dead.
const settingsReducer = {
  reducers: {
    [SET_REMOVE_DISABLED_ARCHIVES]: (state, payload) =>
      util.setSafe(state, [SETTING_REMOVE_DISABLED], payload),
    [SET_KEEP_INI_ON_UPDATE]: (state, payload) =>
      util.setSafe(state, [SETTING_KEEP_INI_ON_UPDATE], payload),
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
    [SETTING_HUDMODLOADER_PRUNED]: [],
    [SETTING_UNIMAP_PRUNED]: [],
  },
};

function SettingsBase({
  removeDisabledArchives,
  keepIniOnUpdate,
  onToggleRemoveDisabled,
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
    keepIniOnUpdate: util.getSafe(state,
      ['settings', GAME_ID, SETTING_KEEP_INI_ON_UPDATE], true),
  };
}

function mapDispatchToProps(dispatch) {
  return {
    onToggleRemoveDisabled: (enabled) => dispatch({
      type: SET_REMOVE_DISABLED_ARCHIVES, payload: enabled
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
  SET_HUDMODLOADER_PRUNED,
  SET_UNIMAP_PRUNED,
};
