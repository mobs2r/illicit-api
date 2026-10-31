'use strict';

function trayMenu({ signedIn = false, dryRun = true } = {}) {
  if (!signedIn) {
    return [
      { id: 'open', label: 'Open' },
      { id: 'signInSteam', label: 'Sign in with Steam' },
      { id: 'signIn', label: 'Sign in with Chaster' },
      { id: 'signInOmerta', label: 'Sign in with Omerta' },
      { id: 'quit', label: 'Quit' }
    ];
  }
  return [
    { id: 'status', label: dryRun !== false ? 'Test mode' : 'Live', enabled: false },
    { type: 'separator' },
    { id: 'open', label: 'Open' },
    { id: 'beep', label: 'Test beep' },
    { id: 'calibrate', label: 'Calibrate' },
    { id: 'testMode', label: 'Test mode', type: 'checkbox', checked: dryRun !== false },
    { id: 'signOut', label: 'Sign out' },
    { type: 'separator' },
    { id: 'quit', label: 'Quit' }
  ];
}

function wireTrayMenu(template, actions = {}) {
  return template.map(item => {
    if (!item.id || item.enabled === false || item.type === 'separator') return { ...item };
    const run = actions[item.id];
    return { ...item, click: () => { if (typeof run === 'function') run(item); } };
  });
}

module.exports = { trayMenu, wireTrayMenu };
