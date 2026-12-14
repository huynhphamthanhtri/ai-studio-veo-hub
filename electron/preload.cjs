const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('veoDesktop', {
  isElectron: true,
  showItemInFolder: (filePath) => ipcRenderer.invoke('desktop:show-in-folder', filePath),
  openFolder: (folderPath) => ipcRenderer.invoke('desktop:open-folder', folderPath),
  pickOutputFolder: (currentDir) => ipcRenderer.invoke('desktop:pick-folder', currentDir),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  getAppInfo: () => ipcRenderer.invoke('desktop:app-info'),
  relaunchApp: () => ipcRenderer.invoke('desktop:relaunch-app')
});
