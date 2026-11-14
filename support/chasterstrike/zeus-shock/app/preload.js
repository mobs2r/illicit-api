'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('companion', {
  load: () => ipcRenderer.invoke('load'),
  saveSettings: values => ipcRenderer.invoke('save-settings', values),
  signIn: provider => ipcRenderer.invoke('sign-in', provider),
  signOut: () => ipcRenderer.invoke('sign-out'),
  clearPiShock: () => ipcRenderer.invoke('clear-pishock')
});
