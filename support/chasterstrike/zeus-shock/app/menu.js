'use strict';

function trayMenu({ status = 'Chaster-Strike', dryRun = true } = {}) {
  return [
    { id: 'status', label: status, enabled: false },
    { type: 'separator' },
    { id: 'open', label: 'Open' },
    { id: 'beep', label: 'Test beep' },
    { id: 'calibrate', label: 'Calibrate' },
    { id: 'testMode', label: 'Test mode', type: 'checkbox', checked: dryRun !== false },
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
