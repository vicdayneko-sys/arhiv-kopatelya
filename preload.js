const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ArhivMapsDesktop', {
  startDownload: (url, fileName) => ipcRenderer.invoke('maps:start-download', { url, fileName }),
  onProgress: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('maps:download-progress', listener);
    return () => ipcRenderer.removeListener('maps:download-progress', listener);
  },
  listInstalled: () => ipcRenderer.invoke('maps:list-installed'),
  getMendeStatus: () => ipcRenderer.invoke('mende:get-status'),
  getLocalAiStatus: () => ipcRenderer.invoke('ai:local-status'),
  analyzeSatelliteImage: (image, category, context) => ipcRenderer.invoke('ai:analyze-satellite', { image, category, context }),
  researchArchive: (payload) => ipcRenderer.invoke('ai:archive-research', payload)
});