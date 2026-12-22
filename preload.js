'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const on = channel => run => ipcRenderer.on(channel, (_e, value) => run(value));
contextBridge.exposeInMainWorld('api', {
  state: () => ipcRenderer.invoke('state'),
  onState: on('state'),
  set: (key, value) => ipcRenderer.invoke('set', key, value),
  disconnect: () => ipcRenderer.invoke('disconnect'),
  forget: () => ipcRenderer.invoke('forget'),
  driver: action => ipcRenderer.invoke('driver', action),
  guide: () => ipcRenderer.invoke('open-guide'),
  update: { state: () => ipcRenderer.invoke('update:state'), check: () => ipcRenderer.invoke('update:check'), install: () => ipcRenderer.invoke('update:install'), onState: on('update:state') },
});
