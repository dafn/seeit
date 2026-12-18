const win = seeit;
const platform = win.platform;
let filepath;
let folder;
const title = document.getElementById("title");
const label = document.getElementById("label");
const media = document.getElementById("media");
const audioName = document.getElementById("audio-name");
const statusEl = document.getElementById("status");
const zoomLevel = document.getElementById("zoom-level");
const LOADING_DELAY = 400;
const LOAD_TIMEOUT = 15000;
const SORT_KEY = "seeit.sortOrder";

let files = [];
const byName = new Map();
let pendingChanges = new Set();
let sortOrder = "newest";
let current = null;
let first = true;
let busy = false;
let scan = 0;
let refreshTimer;
let scanTimer;
let noticeTimer;
let zoomTimer;
let statusText = "";
let folderWarning = "";
let undoAvailable = false;
let requestedName = null;
let disposed = false;
let retryCount = 0;
let direction = 1;
let pendingIndex = null;
let previewTimer;
let repeatTimer;
let pendingShift = null;

try {
  const saved = localStorage.getItem(SORT_KEY);
  if (saved !== null) {
    if (Object.hasOwn(SORT_OPTIONS, saved)) sortOrder = saved;
    else console.warn("Ignoring unknown sort order:", saved);
  }
} catch (error) {
  console.warn("Cannot read the saved sort order:", error);
}

if (platform === "win32") {
  const titlebarButtons = document.getElementById("win-titlebar-btns"),
    titlebar = document.getElementById("titlebar");

  titlebarButtons.style.visibility = "visible";
  titlebarButtons.innerHTML = `
			<button id="min-btn" class="windows_toolbar_buttons">-</button>
			<button id="max-btn" class="windows_toolbar_buttons">+</button>
			<button id="close-btn" class="windows_toolbar_buttons">x</button>
		`;

  titlebar.classList.add("win");

  document
    .getElementById("close-btn")
    .addEventListener("click", (e) => {
      win.close();
      e.currentTarget.blur();
    });
  document
    .getElementById("min-btn")
    .addEventListener("click", (e) => {
      win.minimize();
      e.currentTarget.blur();
    });
  document
    .getElementById("max-btn")
    .addEventListener("click", (e) => {
      win.toggleMaximize();
      e.currentTarget.blur();
    });
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function setStatus(text) {
  statusText = text;
  if (!noticeTimer) setText(statusEl, [text, folderWarning].filter(Boolean).join(" "));
}

function notify(message) {
  clearTimeout(noticeTimer);
  statusEl.textContent = message;
  noticeTimer = setTimeout(() => {
    noticeTimer = null;
    setStatus(statusText);
  }, 5000);
}

function hideZoom() {
  clearTimeout(zoomTimer);
  setText(zoomLevel, "");
}

function showZoom(scale) {
  clearTimeout(zoomTimer);
  const percent = scale * 100;
  zoomLevel.textContent = `${Number(Math.abs(percent) < 1 ? percent.toPrecision(2) : percent.toFixed(2))}%`;
  zoomTimer = setTimeout(hideZoom, 250);
}

function updateLabel() {
  if (!current) return;
  const { file, index } = current;
  setText(title, file.name);
  if (label.style.visibility === "visible") {
    setText(label, index < 0 ? file.name : `${file.name} (${index + 1} / ${files.length})`);
  }
  setText(audioName, current.kind === "audio" && current.ready ? file.name : "");
}

function preloadNeighbors() {
  if (!current?.ready || repeatTimer) return;
  const { naturalWidth, naturalHeight } = current.element;
  if (naturalWidth * naturalHeight > 16000000) return;
  helper.prefetch(files, current.index, folder, direction);
}

async function showSortMenu(direct) {
  if (busy || (direct && !filepath)) return;
  try {
    await win.showSortMenu(sortOrder, direct);
  } catch (error) {
    notify(`Cannot open the menu: ${error.message}`);
  }
}

function changeSort(order) {
  if (busy || disposed || order === sortOrder) return;
  if (!Object.hasOwn(SORT_OPTIONS, order)) {
    notify("Unknown sort order.");
    return;
  }
  finishNavigation();
  sortOrder = order;
  files.sort(helper.comparisons[order]);
  if (current) {
    current.index = findIndex(current.file.name);
    updateLabel();
    preloadNeighbors();
  }
  try {
    localStorage.setItem(SORT_KEY, order);
  } catch (error) {
    notify(`Sort order changed but could not be saved: ${error.message}`);
  }
}

function clearLoadTimers(selection) {
  clearTimeout(selection.indicator);
  clearTimeout(selection.timeout);
}

function stopMedia(selection) {
  clearLoadTimers(selection);
  helper.cancelPrefetch();
  hideZoom();
  selection.transform = null;
  setText(audioName, "");
  const { element, kind } = selection;
  if (!element) return;
  element.onload = element.onloadeddata = element.onloadedmetadata = null;
  element.onerror = element.onabort = null;
  element.onfocus = element.onmousedown = element.onresize = null;
  document.onmouseup = document.onmousemove = null;
  if (kind !== "image") element.pause();
  element.removeAttribute("src");
  media.replaceChildren();
  if (kind !== "image") element.load();
}

function releaseMedia() {
  const previous = current;
  current = null;
  if (previous && !previous.failed) stopMedia(previous);
}

function fail(selection, reason) {
  if (current !== selection || selection.failed) return;
  selection.ready = false;
  selection.failed = true;
  stopMedia(selection);
  setStatus(`${selection.file.name}: ${reason} Press R to retry or use the arrow keys.`);
  if (first) win.show();
}

async function mediaError(selection) {
  if (current !== selection || selection.failed) return;
  const reason = helper.decodeError(selection);
  const canRedirect = !selection.ready && !selection.redirected;
  fail(selection, reason);
  // Chromium reports access failures and decode failures through the same event.
  try {
    const { code, kind, version } = await win.inspectMedia(selection.file.name);
    if (current !== selection) return;
    if (code) {
      setStatus(`${selection.file.name}: ${helper.fileError(code)} Press R to retry or use the arrow keys.`);
    } else if (canRedirect && version === selection.file.version && kind && kind !== selection.kind) {
      return display(selection.file, selection.index, false, kind);
    }
  } catch (error) {
    if (current === selection) notify(`Could not check the file: ${error.message}`);
  }
}

async function display(file, index = -1, retry = false, detectedKind = null) {
  if (disposed) return;
  const url = file?.version && !retry && !detectedKind ? helper.mediaURL(folder, file) : null;
  const prefetched = url && helper.takePrefetch(url);
  releaseMedia();
  if (!file) {
    setText(title, "seeit");
    setText(label, "");
    setStatus(undoAvailable
      ? "No media remaining. Press Ctrl+Z to restore the last recycled file."
      : filepath ? "No media remaining." : "No file opened");
    win.show();
    return;
  }

  setStatus("");
  // Each request owns its element so a late event cannot mark another file ready.
  const selection = { file, index, ready: false, inspecting: !file.version };
  current = selection;
  updateLabel();
  selection.indicator = setTimeout(() => {
    if (current !== selection || selection.ready || selection.failed) return;
    setStatus(`Loading ${selection.file.name}...`);
    if (first) win.show();
  }, LOADING_DELAY);
  selection.timeout = setTimeout(() => {
    if (!selection.ready) fail(selection, "Loading timed out. Check the drive or network connection.");
  }, LOAD_TIMEOUT);
  if (selection.inspecting) {
    // Establish identity and inspect the header without waiting for the sibling scan.
    let info;
    try {
      info = await win.inspectMedia(file.name);
    } catch (error) {
      return fail(selection, error.message);
    } finally {
      selection.inspecting = false;
    }
    if (current !== selection || selection.failed) return;
    if (info.code) return fail(selection, helper.fileError(info.code));
    const listed = files[selection.index];
    if (listed && listed.version !== info.version) return displayAt(selection.index);
    selection.file = listed || { name: file.name, version: info.version };
    detectedKind = info.kind;
    updateLabel();
  }

  const kind = detectedKind || helper.mediaKind(selection.file);
  const video = kind === "video";
  const audio = kind === "audio";
  const element = prefetched || document.createElement(kind === "image" ? "img" : kind);
  selection.kind = kind;
  selection.redirected = Boolean(detectedKind);
  selection.element = element;
  element.id = kind;
  if (!audio) element.onmousedown = helper.move;
  if (audio || video) {
    element.controls = true;
    element.preload = "auto";
    element.autoplay = false;
    element.loop = element.muted = video;
    // Chromium consumes clicks inside the player. Its popup menu takes focus without an input device.
    element.onfocus = (event) => {
      if (event.sourceCapabilities) element.blur();
    };
    if (video) {
      element.onloadedmetadata = () => {
        if (current !== selection || selection.failed) return;
        if (element.videoWidth === 0 && element.videoHeight === 0) {
          // Audio-only MP4, Ogg, WebM and Matroska need the unmuted, paused player.
          return display(selection.file, selection.index, retry, "audio");
        }
        element.autoplay = true;
      };
    }
  } else {
    element.alt = selection.file.name;
  }
  element.onerror = () => mediaError(selection);
  element.onabort = () => fail(selection, "Loading was interrupted.");
  const loaded = () => {
    if (current !== selection || selection.failed || selection.ready || element.error) return;
    clearLoadTimers(selection);
    setStatus("");
    if (!audio) {
      selection.transform = helper.transform(element, showZoom);
      if (video) element.onresize = selection.transform.resize;
    }
    element.style.visibility = "visible";
    selection.ready = true;
    updateLabel();
    preloadNeighbors();
    if (first) {
      first = false;
      const { width, height } = helper.mediaSize(
        audio ? 480 : video ? element.videoWidth : element.naturalWidth,
        audio ? 200 : video ? element.videoHeight : element.naturalHeight,
      );
      win.show(width, height);
    }
  };
  if (audio || video) element.onloadeddata = loaded;
  else element.onload = loaded;
  media.replaceChildren(element);
  if (!prefetched) {
    element.src = url || helper.mediaURL(folder, selection.file) + (retry ? `&retry=${++retryCount}` : "");
  }
}

function displayAt(index) {
  return display(files[index], index);
}

function showPreview() {
  clearTimeout(previewTimer);
  previewTimer = null;
  const index = pendingIndex;
  pendingIndex = null;
  if (index !== null && index !== current?.index) displayAt(index);
}

function finishNavigation() {
  if (!repeatTimer) return;
  clearTimeout(repeatTimer);
  repeatTimer = null;
  showPreview();
  preloadNeighbors();
}

function navigate(step, repeat = false) {
  if (busy || !files.length) return;
  const index = pendingIndex ?? current?.index ?? -1;
  if (index >= 0 && files.length === 1) return;
  direction = step;
  pendingIndex = index < 0 ? (step > 0 ? 0 : files.length - 1)
    : (index + files.length + step) % files.length;
  if (!repeat) {
    clearTimeout(repeatTimer);
    repeatTimer = null;
    return showPreview();
  }
  // Count every step, but only start a decoder for each preview and the final file.
  if (!repeatTimer) helper.cancelPrefetch();
  previewTimer ??= setTimeout(showPreview, 100);
  clearTimeout(repeatTimer);
  repeatTimer = setTimeout(finishNavigation, 160);
}

function findIndex(name) {
  let entry = byName.get(name);
  if (!entry && platform === "win32") {
    const lower = name.toLowerCase();
    for (const file of files) {
      if (file.name.toLowerCase() !== lower) continue;
      if (entry) return -1;
      entry = file;
    }
  }
  return entry ? helper.lowerBound(files, entry, helper.comparisons[sortOrder]) : -1;
}

function updateListing(updated, changes, compare) {
  const unchanged = (file) => {
    const old = byName.get(file.name);
    return old && old.version === file.version && old.identity === file.identity;
  };
  if (!changes) {
    if (updated.length === files.length && updated.every(unchanged)) return;
    byName.clear();
    for (const file of updated) byName.set(file.name, file);
    files = updated.toSorted(compare);
    return;
  }

  // A requested name omitted from the result disappeared or is no longer media.
  const replacements = new Map(updated.map((file) => [file.name, file]));
  for (const name of changes) {
    const old = byName.get(name);
    const file = replacements.get(name);
    if (file && unchanged(file)) continue;
    if (old) {
      files.splice(helper.lowerBound(files, old, compare), 1);
      byName.delete(name);
    }
    if (file) {
      files.splice(helper.lowerBound(files, file, compare), 0, file);
      byName.set(name, file);
    }
  }
}

async function refresh(changes = null) {
  if (busy || disposed) return;
  clearTimeout(refreshTimer);
  refreshTimer = null;
  pendingChanges = new Set();
  if (!files.length || (changes && platform === "win32" &&
      new Set(changes.map((name) => name.toLowerCase())).size !== changes.length)) {
    // Both sides of a case-only rename can resolve to the same file on Windows.
    changes = null;
  }
  const request = ++scan;
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    if (request !== scan) return;
    folderWarning = "Folder scan is taking longer than expected. Check the drive or press R to retry.";
    setStatus(statusText);
  }, LOAD_TIMEOUT);
  let updated;
  try {
    updated = await win.listMedia(changes);
  } catch (error) {
    if (request !== scan) return;
    if (changes) {
      console.warn("Cannot update changed files; rescanning the folder:", error);
      return refresh();
    }
    showPreview();
    files = [];
    byName.clear();
    if (current) current.index = -1;
    updateLabel();
    helper.cancelPrefetch();
    folderWarning = `Cannot read this folder. Check permissions or reconnect the drive and press R. ${error.message}`;
    setStatus(statusText);
    if (first) win.show();
    return;
  } finally {
    if (request === scan) {
      clearTimeout(scanTimer);
      scanTimer = null;
      if (pendingChanges === null || pendingChanges.size) queueRefresh();
    }
  }
  if (updated === null || busy || request !== scan) return;
  folderWarning = "";
  setStatus(statusText);
  const preferredName = requestedName;
  requestedName = null;
  showPreview();
  const previous = current?.file;
  const compare = helper.comparisons[sortOrder];
  updateListing(updated, changes, compare);
  if (preferredName) {
    const preferred = findIndex(preferredName);
    if (preferred >= 0) return displayAt(preferred);
    notify(`Cannot find ${preferredName} in this folder.`);
  }
  if (!previous) return displayAt(0);

  let index = findIndex(previous.name);
  if (current.inspecting) {
    current.index = index;
    updateLabel();
    return;
  }
  let unchanged = index >= 0 && files[index].version === previous.version;
  if (!unchanged && previous.identity) {
    // Follow a unique rename even if another file now occupies the old path.
    const renamed = files.findIndex((file) => file.identity === previous.identity);
    if (renamed >= 0 && files[renamed].name !== previous.name) {
      index = renamed;
      unchanged = current.ready && helper.mediaKind(files[index]) === helper.mediaKind(previous);
    }
  }
  if (unchanged) {
    current.file = files[index];
    current.index = index;
    updateLabel();
    preloadNeighbors();
    return;
  }
  if (index >= 0) return displayAt(index);
  // Do not substitute an unrelated neighbor for a missing startup file.
  if (current.index < 0) return;
  const next = helper.lowerBound(files, previous, compare);
  displayAt(next === files.length ? 0 : next);
}

function queueRefresh() {
  if (busy || disposed || scanTimer || refreshTimer) return;
  refreshTimer = setTimeout(() => refresh(pendingChanges && [...pendingChanges]), 150);
}

function scheduleRefresh(names) {
  if (disposed) return;
  if (!names) pendingChanges = null;
  else if (pendingChanges) {
    for (const name of names) pendingChanges.add(name);
    if (pendingChanges.size > MAX_FOLDER_CHANGES) pendingChanges = null;
  }
  queueRefresh();
}

function pauseRefresh() {
  busy = true;
  ++scan;
  if (scanTimer) pendingChanges = null;
  clearTimeout(scanTimer);
  clearTimeout(refreshTimer);
  scanTimer = refreshTimer = null;
}

function retry() {
  if (!filepath) return;
  clearTimeout(noticeTimer);
  noticeTimer = null;
  folderWarning = "";
  setStatus("");
  if (current && !current.ready) display(current.file, current.index, true);
  return refresh();
}

async function deleteCurrent() {
  if (busy || repeatTimer || !current?.ready) return;
  const { file, kind, index } = current;
  if (index < 0 || files[index] !== file || !file.version) {
    notify("The selected file is not in the folder listing.");
    return;
  }

  pauseRefresh();
  try {
    if (!await win.confirmTrash(file.name, file.version) || !current?.ready) return;
    if (kind !== "image") releaseMedia();
    const { removed, canUndo } = await win.trashMedia();
    if (!removed) {
      if (!current) displayAt(index);
      return;
    }
    files.splice(index, 1);
    byName.delete(file.name);
    undoAvailable = canUndo;
    if (!files.length && platform !== "win32") return win.close();
    displayAt(index < files.length ? index : 0);
  } catch (error) {
    if (!current) displayAt(index);
    notify(`Could not delete ${file.name}: ${error.message}`);
  } finally {
    busy = false;
    scheduleRefresh([file.name]);
  }
}

async function undoDelete() {
  if (busy) return;
  finishNavigation();
  pauseRefresh();
  try {
    const restored = await win.undoTrash();
    requestedName = restored.name;
    undoAvailable = restored.hasMore;
  } catch (error) {
    notify(`Cannot undo: ${error.message}`);
  } finally {
    busy = false;
  }
  await refresh();
}

async function togglePlayback(player) {
  if (!player.paused) return player.pause();
  try {
    await player.play();
  } catch (error) {
    // Pausing or navigating away can interrupt a pending play request.
    if (current?.element !== player || !current.ready || (error.name === "AbortError" && player.paused)) return;
    notify(`Could not play ${current.file.name}: ${error.message}`);
  }
}

async function openTrim() {
  if (repeatTimer || !current?.ready || current.kind !== "video") return;
  const { file, element } = current;
  const playing = !element.paused;
  element.pause();
  try {
    await win.openTrim(file.name, file.version, element.duration, element.currentTime, element.muted);
  } catch (error) {
    notify(`Cannot open the trimmer: ${error.message}`);
  } finally {
    if (playing && current?.element === element && current.ready && element.paused) {
      await togglePlayback(element);
    }
  }
}

document.ondragover = (e) => e.preventDefault();
document.ondrop = (e) => e.preventDefault();
window.addEventListener("resize", () => current?.transform?.resize());
window.addEventListener("blur", () => {
  pendingShift = null;
  finishNavigation();
});
document.onkeyup = (e) => {
  if (e.code === pendingShift && !busy) {
    label.style.visibility = label.style.visibility === "visible" ? "hidden" : "visible";
    updateLabel();
  }
  pendingShift = null;
  if (e.code === "ArrowLeft" || e.code === "ArrowRight") finishNavigation();
};
document.addEventListener("wheel", (e) => {
  pendingShift = null;
  if (busy || !current?.transform || !e.deltaY) return;
  e.preventDefault();
  current.transform.zoom(e.deltaY < 0 ? 1 : -1);
}, { passive: false });

document.onkeydown = (e) => {
  if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
    if (!e.repeat) {
      pendingShift = !busy && !pendingShift && !e.ctrlKey && !e.altKey && !e.metaKey ? e.code : null;
    }
    return;
  }
  pendingShift = null;
  const plainPress = !e.repeat && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
  if (e.code === "Delete" || e.code === "Backspace") {
    e.preventDefault();
    if (!plainPress) return;
    return deleteCurrent();
  }
  if (platform === "win32" && e.ctrlKey && e.code === "KeyZ" &&
      !e.shiftKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    if (!e.repeat && filepath) return undoDelete();
    return;
  }
  if (busy) return;
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Space", "Tab"].includes(e.code)) {
    e.preventDefault();
  }
  switch (e.code) {
    case "KeyT":
      if (plainPress) return openTrim();
      return;
    case "Space":
    case "KeyM":
      if (!plainPress || !current?.ready || current.kind === "image") return;
      if (e.code === "Space") return togglePlayback(current.element);
      e.preventDefault();
      current.element.muted = !current.element.muted;
      return;
    case "KeyO":
      if (plainPress) return showSortMenu(true);
      return;
    case "KeyR":
      if (plainPress) return retry();
      return;
    case "KeyD": return current?.transform?.rotate(1);
    case "KeyA": return current?.transform?.rotate(-1);
    case "ArrowRight": return navigate(1, e.repeat);
    case "ArrowLeft": return navigate(-1, e.repeat);
    case "KeyW":
    case "ArrowUp": return current?.transform?.zoom(1);
    case "KeyS":
    case "ArrowDown": return current?.transform?.zoom(-1);
    case "Tab": return win.toggleMaximize();
    case "Escape": return win.close();
  }
};

document.oncontextmenu = (e) => {
  e.preventDefault();
  return showSortMenu(false);
};
document.onmousedown = (e) => {
  pendingShift = null;
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  navigate(e.button === 3 ? -1 : 1);
};
document.onauxclick = (e) => {
  if (e.button === 3 || e.button === 4) e.preventDefault();
};

async function startViewer() {
  let unsubscribe, unsubscribeSort;
  window.addEventListener("pagehide", () => {
    disposed = true;
    ++scan;
    clearTimeout(scanTimer);
    clearTimeout(refreshTimer);
    clearTimeout(noticeTimer);
    clearTimeout(previewTimer);
    clearTimeout(repeatTimer);
    repeatTimer = pendingIndex = null;
    unsubscribe?.();
    unsubscribeSort?.();
    releaseMedia();
  }, { once: true });
  try {
    filepath = await win.filepath();
  } catch (error) {
    if (disposed) return;
    setStatus(`Cannot open this window: ${error.message}`);
    win.show();
    return;
  }
  if (disposed) return;
  if (!filepath) return display(null);
  folder = path.dirname(filepath);
  unsubscribe = win.onFolderChanged(scheduleRefresh);
  unsubscribeSort = win.onSortChanged(changeSort);
  display({ name: path.basename(filepath) });
  refresh();
}

startViewer();
