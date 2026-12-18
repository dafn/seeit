const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const { fileArgs, centeredBounds } = require("../src/js/windowing");
const recycleBin = require("../src/js/recycle-bin");
const trim = require("../src/js/trim");

const root = path.resolve(__dirname, "..");
const main = fs.readFileSync(path.join(root, "index.js"), "utf8");

function launch(t, args, platform = "win32") {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const windows = [];
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true, quit: t.mock.fn(),
  });
  const display = { id: 1, scaleFactor: 1.5, workArea: { x: -1280, y: 40, width: 1280, height: 800 } };
  const screen = Object.assign(new EventEmitter(), {
    getCursorScreenPoint: () => ({ x: -10, y: 150 }),
    getDisplayNearestPoint: ({ x }) => x < 0 ? display : null,
    getAllDisplays: () => [display],
    getDisplayMatching: () => display,
  });
  const dialog = { showMessageBox: t.mock.fn(async () => ({ response: 0 })) };
  const watcher = Object.assign(new EventEmitter(), { close: t.mock.fn(() => watcher.emit("close")) });
  const media = {
    ...require("../src/js/trash"), listMedia: t.mock.fn(async () => []), checkMedia: async () => {},
  };
  const handlers = new Map();
  const ipcMain = Object.assign(new EventEmitter(), {
    handle: (name, handler) => handlers.set(name, handler),
  });
  class BrowserWindow extends EventEmitter {
    static getAllWindows() { return windows.filter((w) => !w.closed); }
    static fromWebContents(sender) { return windows.find((w) => w.webContents === sender); }
    constructor(options) {
      super();
      windows.push(this);
      this.options = options;
      this.bounds = options;
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => this.closed, isCrashed: () => this.crashed,
        send: t.mock.fn(),
      });
    }
    async loadURL(url) {
      this.loads = (this.loads ?? 0) + 1;
      this.crashed = false;
      this.webContents.emit("did-start-navigation", { isMainFrame: true });
      this.webContents.mainFrame = { url };
      this.event = { sender: this.webContents, senderFrame: this.webContents.mainFrame };
    }
    isDestroyed() { return this.closed; }
    isVisible() { return this.visible; }
    isMaximized() { return this.maximized; }
    isMinimized() { return false; }
    isFullScreen() { return false; }
    show() { this.visible = true; this.emit("show"); }
    maximize() { this.maximized = true; }
    unmaximize() { this.maximized = false; this.emit("unmaximize"); }
    getBounds() { return this.bounds; }
    getContentSize() { return [this.bounds.width, this.bounds.height]; }
    setBounds(bounds) { this.bounds = { ...bounds }; }
    close() {
      this.emit("close");
      this.closed = true;
      this.emit("closed");
      if (!BrowserWindow.getAllWindows().length) app.emit("window-all-closed");
    }
  }
  const popup = t.mock.fn();
  const Menu = { buildFromTemplate: (items) => ({ popup: (options) => popup(items, options) }) };
  const shell = { trashItem: t.mock.fn(async () => {}) };
  const electron = { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme: {}, screen, shell };
  const modules = { electron, fs: { watch: (_, changed) => {
    watcher.changed = changed;
    return watcher;
  } }, "./src/js/trash": media };
  vm.runInNewContext(main, {
    __dirname: root, console, setTimeout, clearTimeout, AbortController,
    process: { argv: ["seeit", ...args], platform, cwd: () => root },
    require: (id) => modules[id] ?? require(id.startsWith(".") ? path.resolve(root, id) : id),
  }, { filename: "index.js" });
  const invoke = (name, window, ...args) => handlers.get(name)(window.event, ...args);
  return { app, windows, dialog, ipcMain, invoke, watcher, media, display, screen, popup, shell };
}

test("right-click shows read-only shortcuts above sorting; O still opens only sort choices", (t) => {
  const { app, windows, invoke, popup } = launch(t, ["one.jpg"]);
  app.emit("ready");
  invoke("show-sort-menu", windows[0], "oldest", false);
  const [shortcuts, sort] = popup.mock.calls[0].arguments[0];
  assert.equal(shortcuts.label, "Shortcuts");
  assert.equal(sort.label, "Sort by");
  const rows = shortcuts.submenu.filter((item) => item.type !== "separator");
  assert.ok(rows.every((item) => item.enabled === false && !item.accelerator && !item.click));
  assert.ok(rows.some((item) => item.label.includes("Ctrl+Z")));
  assert.ok(rows.some((item) => item.label.includes("Backspace / Delete")));
  invoke("show-sort-menu", windows[0], "oldest", true);
  const direct = popup.mock.calls[1].arguments[0];
  assert.deepEqual(direct.map((item) => item.label), sort.submenu.map((item) => item.label));
  assert.ok(direct.every((item) => item.type === "radio"));
});

test("the trim window is bound to the selected video, keyframes and native save dialog", async (t) => {
  const { app, windows, dialog, invoke } = launch(t, ["first.jpg"]);
  app.emit("ready");
  const [viewer] = windows;
  const scan = t.mock.method(trim, "readKeyframes", async () => [0, 2, 4]);
  const save = t.mock.method(trim, "saveTrim", async () => {});
  dialog.showSaveDialog = t.mock.fn(async () => ({ canceled: true }));
  await assert.rejects(invoke("open-trim", viewer, "first.jpg", "v", 6, 0, false), /video/);
  const editing = invoke("open-trim", viewer, "clip #1.mp4", "v", 6, 3, true);
  await new Promise((resolve) => setImmediate(resolve));
  const editor = windows[1];
  assert.equal(editor.options.parent, viewer);
  assert.equal(invoke("trim-source", editor).url, pathToFileURL(path.join(root, "clip #1.mp4")).href);
  assert.throws(() => invoke("trim-source", viewer), /No active trim/);
  assert.throws(() => invoke("viewer-file", editor), /No active viewer/);
  await invoke("trim-keyframes", editor);
  assert.equal(scan.mock.calls[0].arguments[0].version, "v");
  for (const range of [[-1, 4], [2, 2], [1, 5], [2, NaN], [0, 7]]) {
    await assert.rejects(invoke("save-trim", editor, ...range), /valid clip/);
  }
  assert.equal(dialog.showSaveDialog.mock.callCount(), 0);
  assert.equal(await invoke("save-trim", editor, 2, 5), null);
  assert.equal(save.mock.callCount(), 0);
  const destination = path.join(root, "copy.mp4");
  dialog.showSaveDialog.mock.mockImplementation(async () => ({ filePath: destination }));
  assert.equal(await invoke("save-trim", editor, 2, 5), destination);
  const [session, ...args] = save.mock.calls[0].arguments;
  assert.equal(session.source, path.join(root, "clip #1.mp4"));
  assert.deepEqual(args, [destination, 2, 5]);
  editor.close();
  await editing;
  assert.ok(session.signal.aborted);
  assert.throws(() => invoke("trim-source", editor), /No active trim/);
});

test("an empty Linux viewer offers shortcuts without Windows undo or active sorting", (t) => {
  const { app, windows, invoke, popup } = launch(t, [], "linux");
  app.emit("ready");
  invoke("show-sort-menu", windows[0], "newest", false);
  const [shortcuts, sort] = popup.mock.calls[0].arguments[0];
  assert.ok(shortcuts.submenu.some((item) => item.label?.includes("Tab")));
  assert.ok(!shortcuts.submenu.some((item) => item.label?.includes("Ctrl+Z")));
  assert.equal(sort.enabled, false);
});

test("development and packaged launches keep files in order despite switches and spaces", () => {
  const url = pathToFileURL(path.resolve(root, "third #3.jpg")).href;
  const args = ["first one.jpg", "--original-process-start-time=123", "second.png", url, "--", "-img.jpg"];
  const expected = ["first one.jpg", "second.png", "third #3.jpg", "-img.jpg"].map((name) => path.resolve(root, name));
  assert.deepEqual(fileArgs(["electron", "--allow-file-access-from-files", ".", ...args], root, true), expected);
  assert.deepEqual(fileArgs(["seeit", "--lang", "en", ...args], root, false), expected);
  assert.deepEqual(fileArgs(["electron", ".", "--original-process-start-time", "123"], root, true), []);
});

test("Finder requests queue before ready without duplicates or an extra empty window", (t) => {
  const { app, windows, invoke } = launch(t, ["one.png"], "darwin");
  const event = { preventDefault: t.mock.fn() };
  const names = ["one.png", "two.png", "three.png"].map((name) => path.resolve(root, name));
  app.emit("open-file", event, names[0]);
  app.emit("open-file", event, names[1]);
  assert.equal(windows.length, 0);
  app.emit("ready");
  app.emit("open-file", event, names[2]);
  assert.equal(event.preventDefault.mock.callCount(), 3);
  assert.deepEqual(windows.map((w) => invoke("viewer-file", w)), names);
});

test("a second launch uses its own working directory and empty viewers retain window controls", (t) => {
  const { app, windows, invoke, ipcMain } = launch(t, [], "linux");
  app.emit("ready");
  const cwd = path.resolve(root, "photos");
  app.emit("second-instance", {}, ["seeit", "one.jpg", "two.jpg"], cwd);
  app.emit("second-instance", {}, ["seeit", "ignored"], cwd, { files: [path.join(cwd, "three.jpg")] });
  assert.deepEqual(windows.map((w) => invoke("viewer-file", w)), [
    null, path.join(cwd, "one.jpg"), path.join(cwd, "two.jpg"), path.join(cwd, "three.jpg"),
  ]);
  const [empty, other] = windows;
  assert.equal(empty.options.frame, true);
  ipcMain.emit("show-viewer", empty.event);
  ipcMain.emit("toggle-maximize", empty.event);
  assert.ok(empty.visible && empty.maximized && !other.maximized);
  ipcMain.emit("toggle-maximize", empty.event);
  assert.equal(empty.maximized, false);
  ipcMain.emit("close-viewer", empty.event);
  ipcMain.emit("toggle-maximize", empty.event);
  assert.ok(empty.closed && !empty.maximized && !other.closed);
  assert.equal(app.quit.mock.callCount(), 0);
  windows.slice(1).forEach((w) => w.close());
  assert.equal(app.quit.mock.callCount(), 1);
});

test("initial fitting uses cursor work area in DIPs, including offsets, frame and minimum size", (t) => {
  const { app, screen, windows, ipcMain, display } = launch(t, ["wide.jpg"]);
  app.emit("ready");
  screen.getCursorScreenPoint = () => ({ x: 100, y: 100 });
  const [window] = windows;
  window.getContentSize = () => [window.bounds.width - 1, window.bounds.height];
  ipcMain.emit("show-viewer", window.event, 4000, 2000);
  assert.deepEqual(window.bounds, { x: -1280, y: 120, width: 1280, height: 640 });
  assert.deepEqual(centeredBounds(display.workArea, 10, 30), { x: -704, y: 376, width: 128, height: 128 });
  assert.deepEqual(centeredBounds(display.workArea, 640, 360, 8, 32),
    { x: -964, y: 244, width: 648, height: 392 });
  window.maximize();
  display.workArea = { x: 30, y: 0, width: 2048, height: 1080 };
  screen.emit("display-removed");
  assert.equal(window.bounds.x, -1280);
  window.unmaximize();
  assert.deepEqual(window.bounds, { x: 30, y: 120, width: 1280, height: 640 });
  window.setBounds({ x: 40, y: 50, width: 1600, height: 900 });
  screen.emit("display-metrics-changed");
  assert.equal(window.bounds.width, 1600);
  display.workArea.height = 780;
  screen.emit("display-metrics-changed");
  assert.deepEqual(window.bounds, { x: 40, y: 0, width: 1600, height: 780 });
});

test("watcher batches named changes, requests a full scan for ambiguous events and stops on close", async (t) => {
  const { app, windows, invoke, watcher } = launch(t, ["one.jpg"]);
  app.emit("ready");
  const [window] = windows;
  const { send } = window.webContents;
  await invoke("list-media", window);
  window.emit("focus");
  watcher.changed("change", "one.jpg");
  watcher.changed("change", "one.jpg");
  watcher.changed("rename", "two.png");
  watcher.changed("change", "ignore.txt");
  t.mock.timers.tick(150);
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual([...send.mock.calls[0].arguments[1]], ["one.jpg", "two.png"]);
  watcher.changed("rename", undefined);
  t.mock.timers.tick(150);
  assert.deepEqual([...send.mock.calls[1].arguments], ["folder-changed", null]);
  watcher.changed("change", "three.jpg");
  window.close();
  t.mock.timers.tick(150);
  assert.equal(send.mock.callCount(), 2);
});

test("closing while scanning cancels the scan and never reattaches a watcher or shows a window", async (t) => {
  const { app, windows, media, invoke, watcher } = launch(t, ["one.jpg"]);
  app.emit("ready");
  const [window] = windows;
  const listing = Promise.withResolvers();
  media.listMedia.mock.mockImplementation(() => listing.promise);
  const pending = invoke("list-media", window);
  window.emit("close");
  assert.ok(media.listMedia.mock.calls[0].arguments[1].aborted);
  assert.equal(await invoke("list-media", window), null);
  assert.equal(media.listMedia.mock.callCount(), 1);
  window.emit("closed");
  listing.resolve([]);
  assert.equal(await pending, null);
  t.mock.timers.tick(5000);
  assert.ok(!window.visible);
  assert.equal(watcher.close.mock.callCount(), 1);
});

test("a missing bin needs a separate, default-cancel warning and never creates an undo record", async (t) => {
  const { app, windows, dialog, invoke, media, shell } = launch(t, ["one.jpg"]);
  app.emit("ready");
  const [window] = windows;
  const entry = { isFile: () => true, ino: 12n, size: 10n };
  t.mock.method(fs.promises, "lstat", async () => entry);
  const unlink = t.mock.method(fs.promises, "unlink", async () => {});
  const check = t.mock.method(recycleBin, "isUnavailable", async () => true);
  const approve = () => invoke("confirm-trash", window, "one.jpg", media.version(entry));
  shell.trashItem.mock.mockImplementation(async () => { throw new Error("Failed to perform delete operation"); });

  await approve();
  assert.equal((await invoke("trash-media", window)).removed, false);
  const [parent, warning] = dialog.showMessageBox.mock.calls[1].arguments;
  assert.equal(parent, window);
  assert.equal(warning.type, "warning");
  assert.ok(warning.detail.includes(path.resolve(root, "one.jpg")));
  assert.match(warning.detail, /cannot be undone/i);
  assert.equal(warning.buttons[warning.defaultId], "Cancel");
  assert.equal(warning.buttons[warning.cancelId], "Cancel");
  assert.equal(unlink.mock.callCount(), 0);
  await assert.rejects(invoke("trash-media", window), /not been confirmed/);

  await approve();
  dialog.showMessageBox.mock.mockImplementationOnce(async () => ({
    response: warning.buttons.indexOf("Delete Permanently"),
  }));
  const result = await invoke("trash-media", window);
  assert.ok(result.removed && !result.canUndo);
  assert.equal(unlink.mock.callCount(), 1);
  assert.deepEqual(unlink.mock.calls[0].arguments, [path.resolve(root, "one.jpg")]);
  await assert.rejects(invoke("undo-trash", window), /No recycled files/);

  shell.trashItem.mock.mockImplementation(async () => {});
  await approve();
  assert.ok((await invoke("trash-media", window)).canUndo);
  assert.equal(check.mock.callCount(), 2);
  assert.equal(unlink.mock.callCount(), 1);
});

test("crash recovery is per window, discards approvals and rejects stale window commands", async (t) => {
  const { app, windows, ipcMain, invoke, watcher, dialog } = launch(t, ["one.jpg", "two.jpg"]);
  app.emit("ready");
  const [first, second] = windows;
  const original = first.event;
  await invoke("list-media", first);
  assert.equal(await invoke("confirm-trash", first, "one.jpg", "v1"), true);
  const crash = () => first.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  crash();
  crash();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(watcher.close.mock.callCount(), 1);
  assert.equal(first.loads, 2);
  assert.equal(dialog.showMessageBox.mock.callCount(), 2); // One confirmation and one recovery prompt.
  assert.equal(dialog.showMessageBox.mock.calls[1].arguments[0], first);
  await assert.rejects(invoke("trash-media", first), /not been confirmed/);
  ipcMain.emit("close-viewer", original);
  assert.ok(!first.closed);
  dialog.showMessageBox.mock.mockImplementation(async () => ({ response: 1 }));
  crash();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(first.closed && !second.closed);
  assert.equal(second.loads, 1);
});
