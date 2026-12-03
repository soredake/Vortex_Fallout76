'use strict';

// Small helpers for talking to the user through Vortex notifications. Extension
// code must never throw just because a notification cannot be shown, so these
// degrade to a no-op outside Vortex (and in tests).
function notify(api, notification) {
  if (!api || typeof api.sendNotification !== 'function') return;
  api.sendNotification(notification);
}

/**
 * Reports an INI problem as an error notification. Without this the only trace
 * of a failed read/write is the Vortex log, so mods silently stop loading.
 */
function notifyIniError(api, action, err, id) {
  const detail = err && err.message ? `${err.code ? err.code + ' - ' : ''}${err.message}` : 'unknown error';
  notify(api, {
    id: id || `fallout76-ini-${action}-error`,
    type: 'error',
    title: action === 'read'
      ? 'Error reading Fallout76Custom.ini'
      : 'Error updating Fallout76Custom.ini',
    message: `${detail}. Mods may not load until this is fixed.`,
  });
}

module.exports = { notify, notifyIniError };
