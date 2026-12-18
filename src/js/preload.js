// The renderer runs with nodeIntegration: false and contextIsolation: true,
// so page scripts have no Node.js access. This preload script runs in an
// isolated context before the page loads and is the only bridge between the
// page and the OS: it exposes just these functions on window (via
// contextBridge) and nothing else. Anything not listed here is unreachable
// from the renderer.
const { contextBridge, ipcRenderer } = require("electron");
const path = require("path");
const { pathToFileURL } = require("url");

function subscribe(channel, callback) {
  const listener = (_, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld("seeit", {
  platform: process.platform,
  filepath: () => ipcRenderer.invoke("viewer-file"),
  show: (width, height) => ipcRenderer.send("show-viewer", width, height),
  close: () => ipcRenderer.send("close-viewer"),
  minimize: () => ipcRenderer.send("minimize-viewer"),
  toggleMaximize: () => ipcRenderer.send("toggle-maximize"),
  inspectMedia: (name) => ipcRenderer.invoke("inspect-media", name),
  openTrim: (name, version, duration, position, muted) =>
    ipcRenderer.invoke("open-trim", name, version, duration, position, muted),
  listMedia: (changes) => ipcRenderer.invoke("list-media", changes),
  onFolderChanged: (callback) => subscribe("folder-changed", callback),
  showSortMenu: (order, direct) => ipcRenderer.invoke("show-sort-menu", order, direct),
  onSortChanged: (callback) => subscribe("sort-changed", callback),
  confirmTrash: (name, version) => ipcRenderer.invoke("confirm-trash", name, version),
  trashMedia: () => ipcRenderer.invoke("trash-media"),
  undoTrash: () => ipcRenderer.invoke("undo-trash"),
});

contextBridge.exposeInMainWorld("path", {
  dirname: (filePath) => path.dirname(filePath),
  basename: (filePath) => path.basename(filePath),
  extname: (filePath) => path.extname(filePath),
  join: (folder, name) => path.join(folder, name),
});

contextBridge.exposeInMainWorld("pathToFileURL", (filePath) => pathToFileURL(filePath).href);
