'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('riptide', {
  getState: () => ipcRenderer.invoke('app:state'),
  add: (payload) => ipcRenderer.invoke('dl:add', payload),
  start: (id) => ipcRenderer.invoke('dl:start', id),
  pause: (id) => ipcRenderer.invoke('dl:pause', id),
  remove: (id, deleteFile) => ipcRenderer.invoke('dl:remove', { id, deleteFile }),
  clearFinished: () => ipcRenderer.invoke('dl:clear-finished'),
  openFile: (id) => ipcRenderer.invoke('dl:open-file', id),
  openFolder: (id) => ipcRenderer.invoke('dl:open-folder', id),
  pickDir: (current) => ipcRenderer.invoke('dialog:pick-dir', current),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  resetToken: () => ipcRenderer.invoke('capture:reset-token'),
  winMinimize: () => ipcRenderer.invoke('win:minimize'),
  winMaximize: () => ipcRenderer.invoke('win:maximize'),
  winClose: () => ipcRenderer.invoke('win:close'),
  onUpdate: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('update', handler);
    return () => ipcRenderer.removeListener('update', handler);
  },
  onClipboardUrl: (cb) => {
    const handler = (_e, url) => cb(url);
    ipcRenderer.on('clipboard:url', handler);
    return () => ipcRenderer.removeListener('clipboard:url', handler);
  },
});
