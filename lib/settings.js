'use strict';

const React = require('react');
const { connect } = require('react-redux');
const { Toggle, util } = require('vortex-api');

const { GAME_ID, SETTING_REMOVE_DISABLED } = require('./game');

const SET_REMOVE_DISABLED_ARCHIVES = 'FO76_SET_REMOVE_DISABLED_ARCHIVES';

// Vortex expects an IReducerSpec ({ reducers, defaults }), not a classic
// (state, action) reducer function: a plain function is silently ignored, which
// made the settings toggle appear dead.
const settingsReducer = {
  reducers: {
    [SET_REMOVE_DISABLED_ARCHIVES]: (state, payload) =>
      util.setSafe(state, [SETTING_REMOVE_DISABLED], payload),
  },
  defaults: { [SETTING_REMOVE_DISABLED]: true },
};

function SettingsBase({ removeDisabledArchives, onToggle }) {
  return React.createElement('div', { style: { overflow: 'auto', padding: '15px 0' } },
    React.createElement(Toggle, {
      checked: removeDisabledArchives,
      onToggle: onToggle,
    }, 'Remove disabled mod archives from INI'),
    React.createElement('p', { style: { marginTop: '5px' } },
      'When enabled, .ba2 archives from disabled or uninstalled mods are removed from ',
      React.createElement('code', null, 'sResourceArchive2List'),
      ' in Fallout76Custom.ini. When disabled, only archives from enabled mods are added, ',
      'but existing entries in the INI are preserved.'
    )
  );
}

function mapStateToProps(state) {
  return {
    removeDisabledArchives: util.getSafe(state,
      ['settings', GAME_ID, SETTING_REMOVE_DISABLED], true),
  };
}

function mapDispatchToProps(dispatch) {
  return {
    onToggle: (enabled) => dispatch({
      type: SET_REMOVE_DISABLED_ARCHIVES, payload: enabled
    }),
  };
}

const Settings = connect(mapStateToProps, mapDispatchToProps)(SettingsBase);

module.exports = { Settings, SettingsBase, settingsReducer, SET_REMOVE_DISABLED_ARCHIVES };
