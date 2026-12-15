const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('prishaDesktop', {
  isDesktopApp: true,
  platform: process.platform,
  getConfigSync: () => ipcRenderer.sendSync('prisha:get-config-sync'),
  getConfig: () => ipcRenderer.invoke('prisha:get-config'),
  testServer: (url) => ipcRenderer.invoke('prisha:test-server', url),
  setServerUrl: (url) => ipcRenderer.invoke('prisha:set-server-url', url),
  setAuthToken: (token) => ipcRenderer.invoke('prisha:set-auth-token', token),
  clearAuthToken: () => ipcRenderer.invoke('prisha:clear-auth-token'),
});
