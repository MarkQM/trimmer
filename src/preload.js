'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
const on = (name) => (fn) => { ipcRenderer.on(name, (_e, v) => fn(v)); };

contextBridge.exposeInMainWorld('api', {
  openDialog: call('open-dialog'),
  load: call('load'),
  waveform: call('waveform'),
  proxy: call('proxy'),
  export: call('export'),
  hasGpu: call('has-gpu'),
  cancelExport: () => ipcRenderer.send('export-cancel'),
  showExport: () => ipcRenderer.send('show-export'),
  setDirty: (v) => ipcRenderer.send('dirty', v),
  toggleFullscreen: () => ipcRenderer.send('fullscreen'),
  pathOf: (file) => webUtils.getPathForFile(file),
  onExportProgress: on('export-progress'),
  onProxyProgress: on('proxy-progress'),
  onOpenFile: on('open-file'),
});
