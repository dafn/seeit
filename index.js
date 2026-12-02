const { app, BrowserWindow, ipcMain, nativeTheme } = require("electron");
const path = require("path");
const { pathToFileURL } = require("url");

const { INDEX } = require("./src/js/constants");

// Electron/Chromium may inject switches (e.g. --allow-file-access-from-files) anywhere
// in argv, so strip them before slicing off the executable (and app path in dev).
const getFileArgs = (argv) =>
  argv.filter((arg) => !arg.startsWith("--")).slice(INDEX);

let windows = [];
const windowFilepaths = new WeakMap();

nativeTheme.themeSource = "dark";

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
}

app.on("second-instance", (event, argv) => {
  if (!gotSingleInstanceLock) {
    return;
  }
  const files = getFileArgs(argv);
  if (files.length > 0) {
    files.forEach((file) => createWindow(file));
  } else {
    createWindow(null);
  }
});

const createWindow = (filepath = null) => {
  let window = new BrowserWindow({
    minWidth: 128,
    minHeight: 128,
    autoHideMenuBar: true,
    frame: process.platform != "win32",
    titleBarStyle: process.platform == "win32" ? "default" : "hidden",
    backgroundColor: "#21252B",
    show: process.env.NODE_ENV === "development",
    webPreferences: {
      preload: path.join(__dirname, "src/js/preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  });

  window.loadURL(pathToFileURL(path.join(__dirname, "src/view/index.html")).href);

  windowFilepaths.set(window, filepath);
  windows.push(window);
};

let opened = false;

const openArgvFiles = () => {
  const files = getFileArgs(process.argv);
  if (files.length > 0) {
    files.forEach((file) => createWindow(file));
  } else {
    createWindow(null);
  }
};

if (process.platform == "darwin" && process.env.NODE_ENV !== "development") {
  app.on("will-finish-launching", () => {
    app.on("open-file", (event, path) => {
      event.preventDefault();
      opened = true;
      app.whenReady().then(() => {
        createWindow(path);
      });
    });
  });
  app.on("ready", () => {
    if (!opened && gotSingleInstanceLock) {
      openArgvFiles();
    }
  });
} else {
  app.on("ready", () => {
    if (gotSingleInstanceLock) {
      openArgvFiles();
    }
  });
}

app.on("window-all-closed", app.quit);

const ALLOWED_COMMANDS = [
  "show",
  "close",
  "minimize",
  "maximize",
  "unmaximize",
  "isMaximized",
  "center",
  "setSize",
  "setMaximumSize",
];

ipcMain.on(`remote`, (event, arg) => {
  const [command, ...args] = arg;
  const window = windows.find(
    (window) => !window.isDestroyed() && window.id === event.sender.id
  );

  switch (command) {
    case "filepath":
      event.returnValue = window ? windowFilepaths.get(window) ?? null : null;
      break;
    case "platform":
      event.returnValue = process.platform;
      break;
    default:
      event.returnValue =
        ALLOWED_COMMANDS.includes(command) && typeof window[command] === "function"
          ? window[command](...args) ?? null
          : null;
      break;
  }
});
