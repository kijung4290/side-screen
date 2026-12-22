'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bridge', {
  onCommand: run => ipcRenderer.on('capture:command', (_e, name, data) => run(name, data)),
  ready: () => ipcRenderer.send('capture:ready'),
  offer: data => ipcRenderer.send('capture:offer', data),
  report: data => ipcRenderer.send('capture:report', data),
  input: message => ipcRenderer.send('capture:input', message),
  frame: buffer => ipcRenderer.send('capture:frame', buffer),
});
