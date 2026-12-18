const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("trimVideo", {
  source: () => ipcRenderer.invoke("trim-source"),
  keyframes: () => ipcRenderer.invoke("trim-keyframes"),
  save: (start, end) => ipcRenderer.invoke("save-trim", start, end),
});
