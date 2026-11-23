const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('prishaDesktop', {
  isDesktopApp: true,
  platform: process.platform,
  getConfig: () => ipcRenderer.invoke('prisha:get-config'),
  testServer: (url) => ipcRenderer.invoke('prisha:test-server', url),
  setServerUrl: (url) => ipcRenderer.invoke('prisha:set-server-url', url),
});
