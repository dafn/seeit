const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, shell } = require("electron");
const { watch } = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const { MEDIA_FORMATS, SORT_OPTIONS, MAX_FOLDER_CHANGES } = require("./src/js/constants");
const { fileArgs, centeredBounds, visibleBounds } = require("./src/js/windowing");
const { trashMedia, inspectMedia, listMedia, mediaPath, checkMedia } = require("./src/js/trash");
const restoreMedia = require("./src/js/restore");
const trim = require("./src/js/trim");

const viewerURL = pathToFileURL(path.join(__dirname, "src/view/index.html")).href;
const trimURL = pathToFileURL(path.join(__dirname, "src/view/trim.html")).href;
const viewers = new WeakMap();
const editors = new WeakMap();

nativeTheme.themeSource = "dark";

function openFiles(files) {
  if (!files.length) createWindow();
  else files.forEach((file) => createWindow(file));
}

const launchFiles = fileArgs(process.argv, process.cwd(), process.defaultApp);
if (!app.requestSingleInstanceLock({ files: launchFiles })) {
  app.quit();
} else {
  const pending = new Set(launchFiles);
  let ready = false;
  if (process.platform === "darwin") {
    // Finder can deliver several open-file events before Electron is ready.
    app.on("open-file", (event, file) => {
      event.preventDefault();
      if (ready) createWindow(file);
      else pending.add(path.resolve(file));
    });
  }
  app.on("second-instance", (_, argv, cwd, data) => {
    // Chromium may reorder or add switches to argv in the receiving instance.
    const files = Array.isArray(data?.files) && data.files.every((file) =>
      typeof file === "string" && path.isAbsolute(file))
      ? data.files
      : fileArgs(argv, cwd, process.defaultApp);
    if (ready) openFiles(files);
    else files.forEach((file) => pending.add(file));
  });
  app.once("ready", () => {
    ready = true;
    screen.on("display-removed", fitOpenWindows);
    screen.on("display-metrics-changed", fitOpenWindows);
    openFiles([...pending]);
    pending.clear();
  });
  app.on("window-all-closed", () => app.quit());
}

function pointerDisplay() {
  try {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch (error) {
    // Some Wayland compositors do not expose the global pointer position.
    console.warn("Cannot locate pointer display; using the primary display:", error.message);
    return screen.getPrimaryDisplay();
  }
}

function fitWindow(window) {
  const viewer = viewers.get(window);
  if (!viewer || window.isDestroyed()) return;
  viewer.fitPending = window.isMaximized() || window.isFullScreen() || window.isMinimized();
  if (viewer.fitPending) return;
  const bounds = window.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const next = visibleBounds(area, bounds);
  if (Object.keys(next).some((key) => next[key] !== bounds[key])) window.setBounds(next);
}

function fitOpenWindows() {
  BrowserWindow.getAllWindows().forEach(fitWindow);
}

function stopRenderer(viewer) {
  viewer.approved = null;
  viewer.lifetime.abort();
  viewer.scan?.abort();
  viewer.watcher?.close();
  viewer.watcher = null;
  viewer.lastScan = undefined;
}

function createWindow(filepath = null) {
  const display = pointerDisplay();
  const window = new BrowserWindow({
    ...centeredBounds(display.workArea, 800, 600),
    minWidth: 128,
    minHeight: 128,
    autoHideMenuBar: true,
    frame: process.platform !== "win32",
    titleBarStyle: process.platform === "darwin" ? "hidden" : "default",
    backgroundColor: "#21252B",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "src/js/preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  });

  const openedFile = filepath ? path.resolve(filepath) : null;
  const viewer = {
    openedFile, history: [], approved: null, busy: false,
    lifetime: new AbortController(), recovering: false, closing: false,
    displayId: display.id, sized: false, fitPending: false,
  };
  viewers.set(window, viewer);
  window.webContents.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    stopRenderer(viewer);
    viewer.lifetime = new AbortController();
  });
  const fitIfPending = () => {
    if (viewer.fitPending) fitWindow(window);
  };
  window.on("restore", fitIfPending);
  window.on("unmaximize", fitIfPending);
  window.on("leave-full-screen", fitIfPending);
  window.on("focus", () => {
    // Reconcile missed events on refocus without rescanning on every quick window switch.
    if (!viewer.scan && viewer.lastScan !== undefined && !viewer.lifetime.signal.aborted &&
        (!viewer.watcher || Date.now() - viewer.lastScan >= 30000)) {
      window.webContents.send("folder-changed", null);
    }
  });
  const startup = setTimeout(() => {
    if (!window.isDestroyed() && !viewer.closing) window.show();
  }, 5000);
  window.once("show", () => clearTimeout(startup));
  window.once("close", () => {
    viewer.closing = true;
    stopRenderer(viewer);
  });
  window.once("closed", () => {
    clearTimeout(startup);
    stopRenderer(viewer);
    viewers.delete(window);
  });
  window.webContents.on("before-input-event", (_, input) => {
    // Let the viewer handle Ctrl+Z instead of Electron's default Edit menu.
    window.webContents.setIgnoreMenuShortcuts(input.control && input.code === "KeyZ");
  });
  window.webContents.on("render-process-gone", async (_, details) => {
    if (window.isDestroyed() || viewer.closing || viewer.recovering || details.reason === "clean-exit") return;
    viewer.recovering = true;
    stopRenderer(viewer);
    clearTimeout(startup);
    try {
      if (!window.isVisible()) window.show();
      const { response } = await dialog.showMessageBox(window, {
        type: "error",
        message: "This viewer stopped unexpectedly.",
        detail: "Reload the window or close it. Other windows will stay open.",
        buttons: ["Reload", "Close"],
        defaultId: 0,
        cancelId: 1,
      });
      if (window.isDestroyed() || viewer.closing) return;
      if (response !== 0) return window.close();
      viewer.recovering = false;
      loadViewer(window, viewer);
    } catch (error) {
      if (window.isDestroyed() || viewer.closing) return;
      dialog.showErrorBox("Cannot recover seeit", error.message);
      window.close();
    }
  });
  loadViewer(window, viewer);
}

function loadViewer(window, viewer) {
  window.loadURL(viewerURL).catch((error) => {
    if (window.isDestroyed() || viewer.closing || viewer.recovering || window.webContents.isCrashed()) return;
    dialog.showErrorBox("Cannot start seeit", error.message);
    window.close();
  });
}

function mainFrameWindow(event, url) {
  if (event.sender.isDestroyed() || event.sender.isCrashed()) return null;
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== url) return null;
  const window = BrowserWindow.fromWebContents(event.sender);
  return window && !window.isDestroyed() ? window : null;
}

function senderWindow(event) {
  const window = mainFrameWindow(event, viewerURL);
  const viewer = viewers.get(window);
  if (!viewer || viewer.closing || viewer.lifetime.signal.aborted) return null;
  return window;
}

function getViewer(window) {
  const viewer = viewers.get(window);
  if (!viewer?.openedFile) throw new Error("No active viewer folder.");
  return { window, viewer, signal: viewer.lifetime.signal };
}

ipcMain.handle("viewer-file", (event) => {
  const window = senderWindow(event);
  if (!window) throw new Error("No active viewer window.");
  return viewers.get(window).openedFile;
});

ipcMain.on("show-viewer", (event, width, height) => {
  const window = senderWindow(event);
  if (!window) return;
  const viewer = viewers.get(window);
  if (!viewer.sized && Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    viewer.sized = true;
    if (!window.isMaximized() && !window.isFullScreen() && !window.isMinimized()) {
      const bounds = window.getBounds();
      // Fractional DPI rounding can look like a border on a frameless window.
      const [contentWidth, contentHeight] = process.platform === "win32"
        ? [bounds.width, bounds.height]
        : window.getContentSize();
      // Loading may outlast a cursor move or even a monitor disconnect.
      const initial = !window.isVisible() && screen.getAllDisplays().find(({ id }) => id === viewer.displayId);
      const display = initial || screen.getDisplayMatching(bounds);
      window.setBounds(centeredBounds(display.workArea, width, height,
        bounds.width - contentWidth, bounds.height - contentHeight));
    }
  }
  if (!window.isVisible() && !window.isMinimized()) window.show();
});

ipcMain.on("close-viewer", (event) => senderWindow(event)?.close());
ipcMain.on("minimize-viewer", (event) => senderWindow(event)?.minimize());
ipcMain.on("toggle-maximize", (event) => {
  const window = senderWindow(event);
  if (!window) return;
  if (window.isMaximized()) window.unmaximize();
  else window.maximize();
});

ipcMain.handle("inspect-media", (event, name) =>
  inspectMedia(getViewer(senderWindow(event)).viewer.openedFile, name)
);

ipcMain.handle("open-trim", async (event, name, version, duration, position, muted) => {
  const { window, viewer, signal } = getViewer(senderWindow(event));
  if (viewer.busy) throw new Error("Another operation is in progress.");
  const source = mediaPath(viewer.openedFile, name);
  if (!MEDIA_FORMATS.get(path.extname(source).toLowerCase())?.muxer) {
    throw new Error("Trimming requires a supported video file extension.");
  }
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) {
    throw new Error("Cannot determine the length of this video.");
  }
  viewer.busy = true;
  try {
    await checkMedia(source, version);
    if (signal.aborted) return;
    const area = screen.getDisplayMatching(window.getBounds()).workArea;
    const editor = new BrowserWindow({
      parent: window, modal: true, show: false, autoHideMenuBar: true,
      ...centeredBounds(area, 900, 680),
      minWidth: Math.min(area.width, 500), minHeight: Math.min(area.height, 400),
      backgroundColor: "#101316",
      webPreferences: {
        preload: path.join(__dirname, "src/js/trim-preload.js"),
        nodeIntegration: false, contextIsolation: true, sandbox: true,
      },
    });
    const controller = new AbortController();
    const session = { editor, source, version, duration, position, muted, signal: controller.signal };
    editors.set(editor, session);
    const close = () => editor.close();
    signal.addEventListener("abort", close, { once: true });
    editor.on("close", (event) => {
      controller.abort();
      // Keep the process alive until the export has cleaned up its temporary file.
      if (session.saving) event.preventDefault();
    });
    const closed = new Promise((resolve) => editor.once("closed", () => {
      controller.abort();
      signal.removeEventListener("abort", close);
      editors.delete(editor);
      resolve();
    }));
    try {
      await editor.loadURL(trimURL);
      if (!editor.isDestroyed()) editor.show();
      await closed;
    } catch (error) {
      if (!editor.isDestroyed()) editor.close();
      throw error;
    }
  } finally {
    viewer.busy = false;
  }
});

function getEditor(event) {
  const session = editors.get(mainFrameWindow(event, trimURL));
  if (!session || session.signal.aborted) throw new Error("No active trim window.");
  return session;
}

ipcMain.handle("trim-source", (event) => {
  const { source, position, muted } = getEditor(event);
  return { url: pathToFileURL(source).href, name: path.basename(source), position, muted };
});

ipcMain.handle("trim-keyframes", (event) => {
  const session = getEditor(event);
  session.scan ??= trim.readKeyframes(session);
  return session.scan;
});

ipcMain.handle("save-trim", async (event, start, end) => {
  const session = getEditor(event);
  const { editor, source, duration, signal } = session;
  if (session.saving) throw new Error("Already saving a copy.");
  session.saving = true;
  try {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start ||
        end > duration || !(await session.scan)?.includes(start)) {
      throw new Error("Select a valid clip starting at a keyframe.");
    }
    signal.throwIfAborted();
    const { dir, name, ext } = path.parse(source);
    const { canceled, filePath } = await dialog.showSaveDialog(editor, {
      title: "Save trimmed copy as a new file",
      defaultPath: path.join(dir, `${name}-trimmed${ext}`),
      filters: [{ name: "Video", extensions: [ext.slice(1)] }],
    });
    if (canceled || signal.aborted) return null;
    const destination = path.extname(filePath) ? filePath : filePath + ext;
    await trim.saveTrim(session, destination, start, end);
    return destination;
  } finally {
    session.saving = false;
    if (signal.aborted && !editor.isDestroyed()) editor.close();
  }
});

function shortcutMenu() {
  const shortcut = (keys, action) => ({ label: `${keys}  -  ${action}`, enabled: false });
  return [
    shortcut("Left Arrow", "Previous file"),
    shortcut("Right Arrow", "Next file"),
    shortcut("Shift", "Show or hide filename and position"),
    shortcut("Space", "Play or pause video or audio"),
    shortcut("M", "Mute or unmute video or audio"),
    shortcut("T", "Trim video and save a copy"),
    shortcut("O", "Open sort options"),
    shortcut("R", "Retry loading and refresh folder"),
    { type: "separator" },
    shortcut("Up Arrow / W", "Zoom in"),
    shortcut("Down Arrow / S", "Zoom out"),
    shortcut("A", "Rotate left"),
    shortcut("D", "Rotate right"),
    { type: "separator" },
    shortcut("Backspace / Delete", "Ask to move file to trash"),
    shortcut("Enter", "Confirm move to trash"),
    shortcut("Escape", "Cancel deletion"),
    ...(process.platform === "win32" ? [shortcut("Ctrl+Z", "Restore last recycled file")] : []),
    { type: "separator" },
    shortcut("Tab", "Maximize or restore window"),
    shortcut("Escape", "Close window"),
  ];
}

ipcMain.handle("show-sort-menu", (event, order, direct) => {
  const window = senderWindow(event);
  if (!window) return;
  const viewer = viewers.get(window);
  if (viewer.busy || (direct && !viewer.openedFile)) return;
  const { signal } = viewer.lifetime;
  const choices = Object.entries(SORT_OPTIONS).map(([id, label]) => ({
    label,
    type: "radio",
    checked: id === order,
    click() {
      if (!signal.aborted && !window.isDestroyed()) window.webContents.send("sort-changed", id);
    },
  }));
  const menu = Menu.buildFromTemplate(direct ? choices : [
    { label: "Shortcuts", submenu: shortcutMenu() },
    { label: "Sort by", submenu: choices, enabled: Boolean(viewer.openedFile) },
  ]);
  const options = { window };
  if (direct) {
    const [width, height] = window.getContentSize();
    options.x = Math.floor(width / 2);
    options.y = Math.floor(height / 2);
  }
  menu.popup(options);
});

function watchFolder(window, viewer) {
  if (viewer.watcher || window.isDestroyed()) return;
  const { signal } = viewer.lifetime;
  const original = path.basename(viewer.openedFile);
  let pending = new Set();
  let timer;
  try {
    const watcher = watch(path.dirname(viewer.openedFile), (event, name) => {
      if (signal.aborted || viewer.watcher !== watcher || !pending) return;
      // Some watchers omit the filename or only report one side of a rename.
      if (!name || path.basename(name) !== name || name.includes("\uFFFD") ||
          (process.platform === "darwin" && event === "rename")) {
        pending = null;
      } else {
        const direct = process.platform === "win32"
          ? name.toLowerCase() === original.toLowerCase()
          : name === original;
        if (!direct &&
            !MEDIA_FORMATS.has(path.extname(name).toLowerCase())) return;
        pending.add(name);
        if (pending.size > MAX_FOLDER_CHANGES) pending = null;
      }
      timer ??= setTimeout(() => {
        timer = null;
        if (signal.aborted || viewer.watcher !== watcher || window.isDestroyed()) return;
        window.webContents.send("folder-changed", pending && [...pending]);
        pending = new Set();
      }, 50);
    });
    viewer.watcher = watcher;
    watcher.once("close", () => clearTimeout(timer));
    watcher.on("error", (error) => {
      console.warn("Folder watch failed:", error);
      watcher.close();
      if (viewer.watcher !== watcher || signal.aborted || window.isDestroyed()) return;
      viewer.watcher = null;
      window.webContents.send("folder-changed", null);
    });
  } catch (error) {
    console.warn("Cannot watch folder; refreshing on focus:", error);
  }
}

ipcMain.handle("list-media", async (event, changes) => {
  // A queued focus refresh can arrive between "close" and "closed".
  const window = senderWindow(event);
  if (!window) return null;
  const { viewer } = getViewer(window);
  viewer.scan?.abort();
  const scan = new AbortController();
  viewer.scan = scan;
  try {
    // Changes during the initial enumeration must reach the next update too.
    watchFolder(window, viewer);
    const entries = await listMedia(viewer.openedFile, scan.signal, changes);
    if (scan.signal.aborted) return null;
    if (!changes) viewer.lastScan = Date.now();
    return entries;
  } catch (error) {
    if (scan.signal.aborted && error === scan.signal.reason) return null;
    if (!scan.signal.aborted) {
      viewer.lastScan = 0;
      viewer.watcher?.close();
      viewer.watcher = null;
    }
    throw error;
  } finally {
    if (viewer.scan === scan) viewer.scan = null;
  }
});

ipcMain.handle("confirm-trash", async (event, name, version) => {
  const { window, viewer, signal } = getViewer(senderWindow(event));
  if (viewer.busy) throw new Error("Another operation is in progress.");
  viewer.busy = true;
  viewer.approved = null;
  try {
    const target = mediaPath(viewer.openedFile, name);
    await checkMedia(target, version);
    if (signal.aborted) return false;
    const action = process.platform === "win32" ? "Move to Recycle Bin" : "Move to Trash";
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      signal,
      message: `${action}?`,
      detail: target,
      buttons: [action, "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0 || signal.aborted || window.isDestroyed()) return false;
    viewer.approved = { name, version };
    return true;
  } finally {
    viewer.busy = false;
  }
});

ipcMain.handle("trash-media", async (event) => {
  const { window, viewer, signal } = getViewer(senderWindow(event));
  if (viewer.busy || !viewer.approved) throw new Error("Deletion has not been confirmed.");
  const { name, version } = viewer.approved;
  viewer.approved = null;
  viewer.busy = true;
  async function confirmPermanent(target) {
    const { response } = await dialog.showMessageBox(window, {
      type: "warning",
      signal,
      message: "Permanently delete this file?",
      detail: `The Recycle Bin is unavailable on this drive. This cannot be undone.\n\n${target}`,
      buttons: ["Cancel", "Delete Permanently"],
      defaultId: 0,
      cancelId: 0,
    });
    return response === 1 && !signal.aborted && !window.isDestroyed();
  }
  try {
    // The renderer releases video handles after confirmation. Recheck the file now.
    const windows = process.platform === "win32";
    const { removed, record } = await trashMedia(viewer.openedFile, name, shell, version, signal,
      windows ? confirmPermanent : undefined);
    if (windows && record) viewer.history.push(record);
    return { removed, canUndo: viewer.history.length > 0 };
  } finally {
    viewer.busy = false;
  }
});

ipcMain.handle("undo-trash", async (event) => {
  const { viewer, signal } = getViewer(senderWindow(event));
  if (viewer.busy) throw new Error("Another operation is in progress.");
  viewer.approved = null;
  if (!viewer.history.length) throw new Error("No recycled files to restore in this window.");
  viewer.busy = true;
  try {
    const name = await restoreMedia(viewer.history.at(-1), undefined, signal);
    viewer.history.pop();
    return { name, hasMore: viewer.history.length > 0 };
  } finally {
    viewer.busy = false;
  }
});
