'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('companion', {
  load: () => ipcRenderer.invoke('load'),
  saveSettings: values => ipcRenderer.invoke('save-settings', values),
  signIn: () => ipcRenderer.invoke('sign-in')
});
