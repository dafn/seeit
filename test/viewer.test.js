const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

async function viewer(t, names, overrides = {}, saved = new Map()) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const files = names.map((name, index) => ({
    name, version: String(index), modified: names.length - index, size: index + 1,
  }));
  const events = {};
  const prefetched = [];
  const element = () => ({
    style: {}, classList: { add() {} }, addEventListener() {},
    get innerText() { return this.textContent; },
    get offsetLeft() { return parseFloat(this.style.left ?? 500); },
    get offsetTop() { return parseFloat(this.style.top ?? 375); },
    canPlayType: () => "maybe",
    replaceChildren(child) { this.child = child; },
    pause() { this.paused = true; }, removeAttribute(key) { delete this[key]; }, load() {},
  });
  const elements = {};
  const document = {
    createElement: element,
    getElementById: (name) => elements[name] ??= element(),
    addEventListener(name, callback) { events[name] = callback; },
  };
  const bridge = {
    platform: "win32",
    filepath: async () => path.resolve(names[0].toUpperCase()),
    show: t.mock.fn(),
    close: t.mock.fn(),
    minimize: t.mock.fn(),
    toggleMaximize: t.mock.fn(),
    inspectMedia: async () => ({ version: "0" }),
    listMedia: async () => files,
    onFolderChanged(callback) { events.folder = callback; return () => {}; },
    onSortChanged(callback) { events.sort = callback; return () => {}; },
    showSortMenu: t.mock.fn(async () => {}),
    confirmTrash: t.mock.fn(async () => true),
    trashMedia: t.mock.fn(async () => ({ removed: true, canUndo: true })),
    ...overrides,
  };
  const context = vm.createContext({
    document, seeit: bridge, path,
    localStorage: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
    },
    Image: function Image() {
      const image = element();
      prefetched.push(image);
      return image;
    },
    pathToFileURL: (file) => pathToFileURL(file).href,
    window: {
      innerWidth: 1000, innerHeight: 750,
      addEventListener(name, callback) { events[name] = callback; },
    },
    setTimeout, clearTimeout,
  });
  for (const script of ["constants", "helpers", "index"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "src", "js", `${script}.js`), "utf8");
    vm.runInContext(source, context, { filename: `${script}.js` });
  }
  await new Promise((resolve) => setImmediate(resolve));
  return {
    bridge, document, elements, events, prefetched,
    resize(width, height) {
      context.window.innerWidth = width;
      context.window.innerHeight = height;
      events.resize();
    },
    wheel(deltaY, clientX = 500, clientY = 375, deltaMode = 0) {
      events.wheel({ deltaY, clientX, clientY, deltaMode, preventDefault() {} });
    },
    mouse: (button) => document.onmousedown({ button, preventDefault() {} }),
    contextMenu: () => document.oncontextmenu({ preventDefault() {} }),
    key: (code, flags) => document.onkeydown({ code, preventDefault() {}, ...flags }),
    tapShift(code = "ShiftLeft") {
      document.onkeydown({ code, shiftKey: true, preventDefault() {} });
      document.onkeyup({ code });
    },
    media: () => elements.media.child,
  };
}

function geometry(element) {
  const { width, height, left = 0, top = 0, transform } = element.style;
  const [, degrees] = transform.match(/rotate\((\d+)deg\)/);
  const round = (value) => Number(parseFloat(value).toFixed(5));
  return [width, height, left, top, degrees].map(round);
}

test("wheel and keys zoom around the media center and the indicator lasts 250 ms", async (t) => {
  const { media, wheel, key, elements } = await viewer(t, ["large.jpg"]);
  const image = media();
  Object.assign(image, { naturalWidth: 4000, naturalHeight: 3000 });
  image.onload();
  const hud = elements["zoom-level"];
  wheel(0);
  assert.deepEqual(geometry(image), [1000, 750, 0, 0, 0]);
  wheel(-100, 750, 125);
  assert.deepEqual(geometry(image), [1050, 787.5, 0, 0, 0]);
  assert.equal(hud.textContent, "26.25%");
  t.mock.timers.tick(249);
  assert.equal(hud.textContent, "26.25%");
  await key("ArrowUp");
  assert.deepEqual(geometry(image), [1100, 825, 0, 0, 0]);
  t.mock.timers.tick(249);
  assert.equal(hud.textContent, "27.5%");
  t.mock.timers.tick(1);
  assert.equal(hud.textContent, "");
  for (const code of ["Digit0", "Digit1", "KeyF"]) await key(code);
  assert.deepEqual(geometry(image), [1100, 825, 0, 0, 0]);
});

test("each wheel event is one fixed step, zoom is unbounded, and navigation resets the view", async (t) => {
  const { media, wheel, key, elements } = await viewer(t, ["a.png", "b.png"]);
  const image = media();
  Object.assign(image, { naturalWidth: 4000, naturalHeight: 3000 });
  image.onload();
  wheel(-1);
  wheel(-100000);
  assert.equal(geometry(image)[0], 1100);
  wheel(3, 500, 375, 1);
  wheel(1, 500, 375, 2);
  assert.equal(geometry(image)[0], 1000);
  for (let i = 0; i < 20; i++) wheel(100);
  assert.equal(geometry(image)[0], 0);
  assert.equal(elements["zoom-level"].textContent, "0%");
  await key("ArrowDown");
  assert.equal(elements["zoom-level"].textContent, "-1.25%");
  assert.match(image.style.transform, /scale\(-1\)/);
  wheel(-100);
  wheel(-100);
  assert.deepEqual(geometry(image), [50, 37.5, 0, 0, 0]);
  assert.doesNotMatch(image.style.transform, /scale\(-1\)/);
  for (let i = 0; i < 640; i++) wheel(-1);
  assert.equal(geometry(image)[0], 32050);
  await key("ArrowRight");
  assert.equal(elements["zoom-level"].textContent, "");
  Object.assign(media(), { naturalWidth: 4000, naturalHeight: 3000 });
  media().onload();
  assert.deepEqual(geometry(media()), [1000, 750, 0, 0, 0]);
});

test("rotation and resize refit until manual zoom, then preserve actual scale", async (t) => {
  const { media, resize, key } = await viewer(t, ["wide.png"]);
  const image = media();
  Object.assign(image, { naturalWidth: 4000, naturalHeight: 3000 });
  image.onload();
  await key("KeyA");
  assert.deepEqual(geometry(image), [750, 562.5, 0, 0, 270]);
  resize(1600, 1200);
  assert.deepEqual(geometry(image), [1200, 900, 0, 0, 270]);
  await key("KeyW");
  await key("KeyD");
  assert.deepEqual(geometry(image), [1260, 945, 0, 0, 0]);
  resize(800, 600);
  assert.deepEqual(geometry(image), [1260, 945, 0, 0, 0]);
  await key("KeyS");
  assert.equal(geometry(image)[0], 1220);
});

test("left drag moves fitted images and videos freely without recentering", async (t) => {
  const { document, media, key, resize } = await viewer(t, ["image.jpg", "movie.mp4"]);
  const image = media();
  image.onload();
  const start = { button: 0, clientX: 400, clientY: 300, preventDefault() {} };
  image.onmousedown({ ...start, currentTarget: image });
  document.onmousemove({ ...start, clientX: 401, clientY: 299 });
  assert.equal(image.style.left, "501px");
  assert.equal(image.style.top, "374px");
  document.onmouseup();
  assert.equal(document.onmousemove, null);

  await key("ArrowRight");
  const video = media();
  Object.assign(video, { videoWidth: 1000, videoHeight: 750 });
  video.onloadeddata();
  await key("ArrowDown");
  video.onmousedown({ ...start, currentTarget: video, offsetY: 700 });
  document.onmousemove({ ...start, clientX: 1400, clientY: -600 });
  document.onmouseup();
  await key("KeyD");
  resize(1200, 1200);
  assert.deepEqual(geometry(video), [950, 712.5, 1500, -525, 90]);
  assert.equal(video.style.cursor, undefined);
});

test("side buttons wrap once and either Shift key toggles the position", async (t) => {
  const { key, mouse, elements, tapShift } = await viewer(t, ["a.jpg", "b.mp4", "c.jpg"]);
  tapShift();
  assert.equal(elements.label.style.visibility, "visible");
  assert.equal(elements.label.innerText, "a.jpg (1 / 3)");
  mouse(3);
  assert.equal(elements.label.innerText, "c.jpg (3 / 3)");
  mouse(4);
  assert.equal(elements.label.innerText, "a.jpg (1 / 3)");
  mouse(4);
  for (const code of ["Home", "End", "PageUp", "PageDown"]) await key(code);
  for (const button of [0, 1, 2, 5]) mouse(button);
  assert.equal(elements.label.innerText, "b.mp4 (2 / 3)");
  tapShift("ShiftRight");
  assert.equal(elements.label.style.visibility, "hidden");
});

test("Shift only toggles on release when used alone", async (t) => {
  const { key, document, elements, events, mouse } = await viewer(t, ["one.jpg"]);
  const shift = () => key("ShiftLeft", { shiftKey: true });
  const release = () => document.onkeyup({ code: "ShiftLeft" });
  for (const interrupt of [() => key("Space", { shiftKey: true }), () => mouse(0), events.blur]) {
    shift();
    interrupt();
    release();
    assert.notEqual(elements.label.style.visibility, "visible");
  }
  shift();
  await key("ShiftLeft", { shiftKey: true, repeat: true });
  assert.notEqual(elements.label.style.visibility, "visible");
  release();
  assert.equal(elements.label.innerText, "one.jpg (1 / 1)");
});

test("both menu entry points reorder in memory, preserve playback and save the order", async (t) => {
  const saved = new Map();
  const listing = t.mock.fn(async () => [
    { name: "clip2.mp4", version: "0", size: 8, modified: 3 },
    { name: "clip10.mp4", version: "1", size: 3, modified: 2 },
    { name: "clip1.mp4", version: "2", size: 5, modified: 1 },
  ]);
  const { bridge, key, events, contextMenu, elements, media, tapShift } =
    await viewer(t, ["clip2.mp4"], { listMedia: listing }, saved);
  const video = media();
  video.onloadeddata();
  video.currentTime = 11;
  tapShift();
  await key("ArrowUp");
  await key("KeyD");
  const transform = video.style.transform;
  await contextMenu();
  await key("KeyO");
  assert.deepEqual(bridge.showSortMenu.mock.calls.map((call) => [...call.arguments]),
    [["newest", false], ["newest", true]]);
  for (const [order, position] of [
    ["oldest", 3], ["newest", 1], ["largest", 1], ["smallest", 3], ["nameAsc", 2],
  ]) {
    events.sort(order);
    assert.equal(elements.label.innerText, `clip2.mp4 (${position} / 3)`);
  }
  assert.equal(media(), video);
  assert.equal(media().currentTime, 11);
  assert.equal(media().style.transform, transform);
  assert.equal(listing.mock.callCount(), 1);
  await key("ArrowRight");
  assert.equal(elements.title.innerText, "clip10.mp4");
  events.sort("nameDesc");
  assert.equal(elements.label.innerText, "clip10.mp4 (1 / 3)");
  assert.equal(saved.get("seeit.sortOrder"), "nameDesc");
});

test("a saved natural order survives rename, insertion, deletion and undo", async (t) => {
  let files = [
    { name: "item2.jpg", version: "0", identity: "same" },
    { name: "item10.jpg", version: "1" },
    { name: "item1.jpg", version: "2" },
  ];
  const { bridge, key, media, events, elements, tapShift } = await viewer(t, ["item2.jpg"],
    { listMedia: async () => files }, new Map([["seeit.sortOrder", "nameAsc"]]));
  tapShift();
  const original = media();
  original.onload();
  assert.equal(elements.label.innerText, "item2.jpg (2 / 3)");
  const renamed = { name: "item12.jpg", version: "3", identity: "same" };
  files = [renamed, ...files.slice(1), { name: "item4.jpg", version: "4" }];
  events.folder(["item2.jpg", "item12.jpg", "item4.jpg"]);
  t.mock.timers.tick(150);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(media(), original);
  assert.equal(elements.label.innerText, "item12.jpg (4 / 4)");
  await key("Backspace");
  assert.deepEqual([...bridge.confirmTrash.mock.calls[0].arguments], ["item12.jpg", "3"]);
  assert.equal(elements.label.innerText, "item1.jpg (1 / 3)");
  bridge.undoTrash = async () => ({ name: "item12.jpg", hasMore: false });
  await key("KeyZ", { ctrlKey: true });
  assert.equal(elements.label.innerText, "item12.jpg (4 / 4)");
});

test("named changes merge in order, including an insertion queued during an outstanding refresh", async (t) => {
  const { events, elements, bridge, media, key, tapShift } = await viewer(t, ["a.jpg", "b.jpg", "c.jpg"]);
  const image = media();
  image.onload();
  tapShift();
  const first = Promise.withResolvers();
  bridge.listMedia = t.mock.fn(async (names) => {
    if (names.includes("b.jpg")) return first.promise;
    return [{ name: "new.jpg", version: "3", modified: 5 }];
  });
  events.folder(["b.jpg"]);
  events.folder(["c.jpg", "b.jpg"]);
  t.mock.timers.tick(150);
  events.folder(["new.jpg"]);
  t.mock.timers.tick(150);
  assert.equal(bridge.listMedia.mock.callCount(), 1);
  first.resolve([{ name: "b.jpg", version: "4", modified: 4 }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements.label.innerText, "a.jpg (2 / 2)");
  t.mock.timers.tick(150);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements.label.innerText, "a.jpg (3 / 3)");
  assert.equal(media(), image);
  assert.deepEqual(bridge.listMedia.mock.calls.map((call) => [...call.arguments[0]]),
    [["b.jpg", "c.jpg"], ["new.jpg"]]);
  await key("ArrowRight");
  assert.equal(elements.title.innerText, "new.jpg");
});

test("rapid navigation in a large listing does not trigger additional scans", async (t) => {
  const names = Array.from({ length: 10000 }, (_, i) => `photo${i}.jpg`);
  const listMedia = t.mock.fn(async () => names.map((name, i) => ({
    name, modified: i, version: String(i),
  })));
  const { elements, key, mouse, tapShift } = await viewer(t, names, { listMedia });
  tapShift();
  for (let i = 0; i < 100; i++) await key("ArrowRight", { repeat: true });
  mouse(3);
  assert.equal(elements.label.innerText, "photo9901.jpg (99 / 10000)");
  assert.equal(listMedia.mock.callCount(), 1);
});

test("a single item is not reloaded and empty results clear the counter", async (t) => {
  const { bridge, elements, key, mouse, media, tapShift } = await viewer(t, ["only.png"]);
  tapShift();
  const image = media();
  mouse(3);
  mouse(4);
  assert.equal(media(), image);
  assert.equal(elements.label.innerText, "only.png (1 / 1)");
  bridge.listMedia = async () => [];
  await key("KeyR");
  mouse(4);
  assert.equal(media(), undefined);
  assert.equal(elements.label.innerText, "");
});

test("loading, stale events, errors and modified/repeated keys cannot start deletion", async (t) => {
  const { bridge, key, media } = await viewer(t, ["one.jpg", "two.mp4"]);
  const lateLoad = media().onload;
  await key("ArrowRight");
  lateLoad();
  await key("Delete");
  media().onerror();
  await key("Backspace");
  await key("ArrowLeft");
  media().onload();
  for (const flag of ["repeat", "altKey", "shiftKey", "ctrlKey", "metaKey"]) {
    await key("Delete", { [flag]: true });
  }
  assert.equal(bridge.confirmTrash.mock.callCount(), 0);
  await key("Backspace");
  assert.deepEqual([...bridge.confirmTrash.mock.calls[0].arguments], ["one.jpg", "0"]);
  media().onloadeddata();
  await key("Backspace", { repeat: true });
  assert.equal(bridge.trashMedia.mock.callCount(), 1);
});

test("cancel and a failed move preserve selection; pending confirmation blocks navigation", async (t) => {
  const { bridge, elements, key, media } = await viewer(t, ["clip.mp4", "next.jpg"]);
  media().onloadeddata();
  const confirmation = Promise.withResolvers();
  bridge.confirmTrash = () => confirmation.promise;
  const pending = key("Delete");
  await key("ArrowRight");
  await key("Backspace");
  confirmation.resolve(false);
  await pending;
  assert.equal(bridge.trashMedia.mock.callCount(), 0);
  assert.equal(elements.title.innerText, "clip.mp4");
  bridge.confirmTrash = async () => true;
  bridge.trashMedia = async () => {
    assert.equal(media(), undefined);
    throw new Error("File locked");
  };
  await key("Delete");
  assert.match(elements.status.textContent, /File locked/);
  assert.equal(elements.title.innerText, "clip.mp4");
  assert.ok(media().onloadeddata);
});

test("cancelling permanent deletion reloads a released video; deleting it offers no undo", async (t) => {
  const { bridge, elements, key, media } = await viewer(t, ["last.mp4"]);
  media().onloadeddata();
  bridge.trashMedia.mock.mockImplementationOnce(async () => ({ removed: false, canUndo: false }));
  await key("Delete");
  assert.equal(elements.title.innerText, "last.mp4");
  media().onloadeddata();
  bridge.trashMedia.mock.mockImplementationOnce(async () => ({ removed: true, canUndo: false }));
  await key("Delete");
  assert.equal(media(), undefined);
  assert.equal(elements.status.textContent, "No media remaining.");
  assert.equal(bridge.close.mock.callCount(), 0);
});

test("last deletion keeps the Windows viewer open and undo redisplays the file", async (t) => {
  const { bridge, elements, key, media } = await viewer(t, ["last.png"]);
  media().onload();
  await key("Delete");
  assert.equal(media(), undefined);
  assert.match(elements.status.textContent, /Ctrl\+Z/);
  bridge.undoTrash = async () => ({ name: "last.png", hasMore: false });
  await key("KeyZ", { ctrlKey: true });
  assert.equal(elements.title.innerText, "last.png");
  assert.ok(media().onload);
});

test("closing while waiting for startup prevents late loading and showing", async (t) => {
  const startup = Promise.withResolvers();
  const listMedia = t.mock.fn();
  const { bridge, events, media } = await viewer(t, [], { filepath: () => startup.promise, listMedia });
  events.pagehide();
  startup.resolve(path.resolve("photo.jpg"));
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(15000);
  assert.equal(listMedia.mock.callCount(), 0);
  assert.equal(media(), undefined);
  assert.equal(bridge.show.mock.callCount(), 0);
});

test("startup displays the requested file before indexing without adopting a replacement", async (t) => {
  const listing = Promise.withResolvers();
  const { bridge, key, media } = await viewer(t, ["first.png"], { listMedia: () => listing.promise });
  const initial = media();
  assert.ok(initial.src);
  initial.onload();
  assert.equal(bridge.show.mock.callCount(), 1);
  await key("Backspace");
  listing.resolve([{ name: "first.png", version: "replacement" }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.notEqual(media(), initial);
  await key("Delete");
  assert.equal(bridge.confirmTrash.mock.callCount(), 0);
});

test("slow video shows a delayed indicator, times out, and R retries with safe dimensions", async (t) => {
  const { bridge, elements, key, media } = await viewer(t, ["slow.mp4"]);
  const old = media();
  const lateLoad = old.onloadeddata;
  t.mock.timers.tick(399);
  assert.equal(elements.status.textContent, "");
  t.mock.timers.tick(1);
  assert.match(elements.status.textContent, /Loading slow.mp4/);
  assert.equal(bridge.show.mock.callCount(), 1);
  t.mock.timers.tick(14599);
  assert.ok(old.src);
  t.mock.timers.tick(1);
  assert.equal(old.src, undefined);
  lateLoad();
  assert.match(elements.status.textContent, /timed out.*R to retry/);
  await key("KeyR");
  assert.notEqual(media(), old);
  Object.assign(media(), { videoWidth: 0, videoHeight: NaN });
  media().onloadeddata();
  assert.deepEqual([...bridge.show.mock.calls.at(-1).arguments], [640, 360]);
  t.mock.timers.tick(20000);
  assert.equal(elements.status.textContent, "");
});

test("missing startup media is not silently replaced by a neighbor; arrows still work", async (t) => {
  const { elements, key, media } = await viewer(t, ["gone.jpg"], {
    inspectMedia: async () => ({ code: "ENOENT" }),
    listMedia: async () => [{ name: "next.png", version: "42" }],
  });
  assert.match(elements.status.textContent, /not found.*R to retry/);
  assert.equal(media(), undefined);
  await key("ArrowRight");
  assert.equal(elements.title.innerText, "next.png");
  media().onload();
});

test("decoder errors, access failures and interrupted loads have recoverable messages", async (t) => {
  const { bridge, elements, key, media } = await viewer(t, ["bad.jpg", "bad.mp4"]);
  await media().onerror();
  assert.match(elements.status.textContent, /decode this image/);
  await key("ArrowRight");
  media().error = { code: 3 };
  await media().onerror();
  assert.match(elements.status.textContent, /damaged/);
  await key("KeyR");
  media().error = { code: 4 };
  await media().onerror();
  assert.match(elements.status.textContent, /Unsupported video/);
  await key("KeyR");
  media().onabort();
  assert.match(elements.status.textContent, /interrupted/);
  await key("KeyR");
  bridge.inspectMedia = async () => ({ code: "EACCES" });
  await media().onerror();
  assert.match(elements.status.textContent, /Access denied/);
});

test("a disconnected folder can be retried without restarting the viewer", async (t) => {
  const { bridge, elements, key, media } = await viewer(t, ["offline.jpg"], {
    inspectMedia: async () => ({ code: "ENODEV" }),
    listMedia: async () => { throw new Error("Drive unavailable"); },
  });
  assert.match(elements.status.textContent, /Reconnect the drive/);
  bridge.inspectMedia = async () => ({ version: "1" });
  bridge.listMedia = async () => [{ name: "offline.jpg", version: "1" }];
  await key("KeyR");
  media().onload();
  assert.equal(elements.status.textContent, "");
});

test("held arrows preview the latest step, flush on release and cannot delete a skipped file", async (t) => {
  const { bridge, document, elements, key, media, prefetched, tapShift } =
    await viewer(t, ["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg"]);
  media().onload();
  await key("ArrowRight");
  const b = media();
  assert.equal(b, prefetched[0]);
  b.onload();
  const previousCount = prefetched.length;
  await key("ArrowRight", { repeat: true });
  await key("ArrowRight", { repeat: true });
  await key("Delete");
  assert.equal(bridge.confirmTrash.mock.callCount(), 0);
  t.mock.timers.tick(99);
  assert.equal(media(), b);
  t.mock.timers.tick(1);
  assert.equal(elements.title.innerText, "d.jpg");
  media().onload();
  assert.equal(prefetched.length, previousCount);
  await key("ArrowRight", { repeat: true });
  document.onkeyup({ code: "ArrowRight" });
  assert.equal(elements.title.innerText, "e.jpg");
  assert.ok(!elements.label.textContent);
  tapShift();
  assert.equal(elements.label.innerText, "e.jpg (5 / 5)");
  media().onload();
  assert.equal(prefetched.length, previousCount + 2);
});

test("refresh preserves useful image requests and large images bypass speculative loads", async (t) => {
  const files = [
    { name: "a.jpg", modified: 3, version: "0" },
    { name: "b.jpg", modified: 2, version: "1", size: 20000000 },
    { name: "c.jpg", modified: 1, version: "2", size: 100 },
  ];
  const { key, media, prefetched } = await viewer(t, ["a.jpg"], { listMedia: async () => files });
  media().onload();
  await key("KeyR");
  assert.equal(prefetched.length, 1);
  assert.match(prefetched[0].src, /c\.jpg/);
  prefetched[0].onload();
  await key("KeyR");
  assert.equal(prefetched.length, 1);
  await key("ArrowRight");
  Object.assign(media(), { naturalWidth: 8000, naturalHeight: 5000 });
  media().onload();
  assert.equal(prefetched.length, 1);
  assert.match(media().src, /b\.jpg/);
});

test("rapid navigation and closing release image preloads, playback and timers", async (t) => {
  const { events, key, media, prefetched, elements } = await viewer(t, ["a.jpg", "b.jpg", "c.mp4"]);
  const image = media();
  image.onload();
  assert.ok(prefetched[0].src);
  await key("ArrowLeft");
  assert.equal(image.src, undefined);
  assert.match(prefetched[0].src, /^data:image\//);
  assert.equal(prefetched[0].onload, null);
  const video = media();
  await key("ArrowRight");
  assert.ok(video.paused);
  assert.equal(video.src, undefined);
  const loading = media();
  events.pagehide();
  t.mock.timers.tick(30000);
  assert.equal(loading.src, undefined);
  assert.equal(elements.status.textContent, "");
});

test("native player controls release keyboard focus without a bubbling click", async (t) => {
  const { document, elements, key, media } = await viewer(t, ["video.mp4", "audio.mp3", "image.jpg"]);
  for (const kind of ["video", "audio"]) {
    const player = media();
    assert.equal(player.id, kind);
    player.onloadeddata();
    document.activeElement = player;
    player.blur = () => { document.activeElement = null; };
    player.onfocus?.({ sourceCapabilities: null });
    assert.equal(document.activeElement, player, "the native popup must retain focus");
    player.onfocus?.({ sourceCapabilities: { firesTouchEvents: false } });
    assert.notEqual(document.activeElement, player);
    await key("ArrowRight");
  }
  assert.equal(elements.title.innerText, "image.jpg");
});

test("T trims only the loaded video, pausing it until the editor closes", async (t) => {
  const closed = Promise.withResolvers();
  const openTrim = t.mock.fn(() => closed.promise);
  const { key, media } = await viewer(t, ["photo.jpg", "music.mp3", "clip.mp4"], { openTrim });
  media().onload();
  await key("KeyT");
  await key("ArrowRight");
  media().onloadeddata();
  await key("KeyT");
  await key("ArrowRight");
  const video = media();
  Object.assign(video, { paused: false, duration: 30, currentTime: 7, play() { this.paused = false; } });
  await key("KeyT");
  video.onloadeddata();
  for (const flag of ["repeat", "ctrlKey", "altKey", "shiftKey", "metaKey"]) {
    await key("KeyT", { [flag]: true });
  }
  assert.equal(openTrim.mock.callCount(), 0);
  const editing = key("KeyT");
  assert.deepEqual([...openTrim.mock.calls[0].arguments], ["clip.mp4", "2", 30, 7, true]);
  assert.equal(video.paused, true);
  closed.resolve();
  await editing;
  assert.equal(video.paused, false);
  video.pause();
  await key("KeyT");
  assert.equal(video.paused, true);
});

test("Space pauses and resumes video and audio once per press without changing the label", async (t) => {
  const { key, media, elements } = await viewer(t, ["clip.mp4", "music.mp3", "photo.jpg"]);
  for (const initiallyPaused of [false, true]) {
    const player = media();
    player.paused = initiallyPaused;
    player.play = async () => { player.paused = false; };
    await key("Space");
    assert.equal(player.paused, initiallyPaused);
    player.onloadeddata();
    await key("Space");
    assert.equal(player.paused, !initiallyPaused);
    for (const flag of ["repeat", "ctrlKey", "altKey", "shiftKey", "metaKey"]) {
      await key("Space", { [flag]: true });
      assert.equal(player.paused, !initiallyPaused);
    }
    await key("Space");
    assert.equal(player.paused, initiallyPaused);
    await key("ArrowRight");
  }
  media().onload();
  await key("Space");
  assert.equal(media().paused, undefined);
  assert.notEqual(elements.label.style.visibility, "visible");
});

test("Space reports play failures only for the current player", async (t) => {
  const { key, media, elements } = await viewer(t, ["first.mp3", "second.mp3"]);
  const pending = Promise.withResolvers();
  media().onloadeddata();
  media().paused = true;
  media().play = () => pending.promise;
  const playing = key("Space");
  await key("ArrowRight");
  pending.reject(new Error("Interrupted"));
  await playing;
  assert.equal(elements.status.textContent, "");
  media().onloadeddata();
  media().paused = true;
  media().play = async () => { throw new Error("Playback blocked"); };
  await key("Space");
  assert.match(elements.status.textContent, /second.mp3: Playback blocked/);
});

test("M toggles the current video or audio once per unmodified press and ignores images", async (t) => {
  const { key, media } = await viewer(t, ["clip.mp4", "sound.mp3", "photo.jpg"]);
  for (const initiallyMuted of [true, false]) {
    const player = media();
    player.onloadeddata();
    await key("KeyM");
    assert.equal(player.muted, !initiallyMuted);
    for (const flag of ["repeat", "ctrlKey", "altKey", "shiftKey", "metaKey"]) {
      await key("KeyM", { [flag]: true });
      assert.equal(player.muted, !initiallyMuted);
    }
    await key("KeyM");
    assert.equal(player.muted, initiallyMuted);
    await key("ArrowRight");
  }
  media().onload();
  await key("KeyM");
  assert.equal(media().muted, undefined);
});

test("mixed folders use paused audio controls, preserve shortcuts and release playback", async (t) => {
  const { bridge, key, media, elements, prefetched, tapShift } =
    await viewer(t, ["photo.AVIF", "sound.MP3", "movie.MKV"]);
  media().onload();
  assert.equal(prefetched.length, 0);
  await key("ArrowRight");
  const audio = media();
  assert.equal(audio.id, "audio");
  assert.equal(audio.controls, true);
  assert.equal(audio.autoplay, false);
  assert.equal(audio.muted, false);
  await key("Delete");
  assert.equal(bridge.confirmTrash.mock.callCount(), 0);
  audio.onloadeddata();
  assert.equal(elements["audio-name"].textContent, "sound.MP3");
  await key("KeyD");
  await key("ArrowUp");
  assert.equal(audio.style.transform, undefined);
  tapShift();
  assert.equal(elements.label.innerText, "sound.MP3 (2 / 3)");
  await key("ArrowRight");
  assert.ok(audio.paused);
  assert.equal(audio.src, undefined);
  assert.equal(elements["audio-name"].textContent, "");
  const movie = media();
  Object.assign(movie, { videoWidth: 320, videoHeight: 180 });
  movie.onloadedmetadata();
  assert.ok(movie.autoplay && movie.muted && movie.loop);
});

test("audio-only video switches players before autoplay and releases the file before trash", async (t) => {
  const { bridge, key, media, elements } = await viewer(t, ["recording.mp4"]);
  const video = media();
  const lateLoad = video.onloadeddata;
  assert.equal(video.autoplay, false);
  Object.assign(video, { videoWidth: 0, videoHeight: 0 });
  await video.onloadedmetadata();
  lateLoad();
  const player = media();
  assert.equal(player.id, "audio");
  assert.equal(player.autoplay, false);
  assert.ok(video.paused);
  player.onloadeddata();
  assert.deepEqual([...bridge.show.mock.calls.at(-1).arguments], [480, 200]);
  bridge.trashMedia = async () => {
    assert.ok(player.paused);
    assert.equal(player.src, undefined);
    return { removed: true, canUndo: true };
  };
  await key("Delete");
  assert.match(elements.status.textContent, /Ctrl\+Z/);
});

test("direct header detection wins over an incorrect extension even if listing finishes first", async (t) => {
  const lookup = Promise.withResolvers();
  const { media, key, bridge, elements } = await viewer(t, ["voice.jpg"], {
    inspectMedia: () => lookup.promise,
  });
  lookup.resolve({ version: "0", kind: "audio" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(media().id, "audio");
  media().error = { code: 4 };
  await media().onerror();
  assert.match(elements.status.textContent, /Unsupported audio/);
  await key("Delete");
  assert.equal(bridge.confirmTrash.mock.callCount(), 0);
});

test("a mislabeled neighbor gets one retry with the detected decoder, never a loop", async (t) => {
  const { media, key, bridge, elements } = await viewer(t, ["first.jpg", "second.jpg"]);
  await key("ArrowRight");
  bridge.inspectMedia = async () => ({ version: "1", kind: "video" });
  await media().onerror();
  assert.equal(media().id, "video");
  bridge.inspectMedia = async () => ({ version: "1", kind: "image" });
  media().error = { code: 3 };
  await media().onerror();
  assert.equal(media(), undefined);
  assert.match(elements.status.textContent, /Video decoding failed/);
  await key("ArrowLeft");
  assert.equal(media().id, "image");
});
