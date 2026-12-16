const helper = (() => {
  const mediaSize = (width, height) => {
    const valid = (value) => Number.isFinite(value) && value > 0;
    return valid(width) && valid(height) ? { width, height } : { width: 640, height: 360 };
  };

  const transform = (element, onZoom) => {
    const state = { scale: 1, rotation: 0, fitted: true };
    let lastFit, zoomOrigin, zoomSteps = 0;
    let lastWidth, lastHeight, lastTransform;

    const layout = (step = 0) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (!vw || !vh) return;
      const { width, height } = mediaSize(
        element.naturalWidth ?? element.videoWidth,
        element.naturalHeight ?? element.videoHeight,
      );
      const sideways = state.rotation % 180 !== 0;
      const w = sideways ? height : width;
      const h = sideways ? width : height;
      const fit = Math.min(vw / w, vh / h);
      if (fit !== lastFit) {
        lastFit = fit;
        zoomOrigin = state.fitted ? fit : state.scale;
        zoomSteps = 0;
      }
      // Count fixed steps so crossing zero and reversing direction stays exact.
      if (step) state.fitted = false;
      zoomSteps += step;
      state.scale = zoomOrigin + fit * (zoomSteps / 20);
      const size = Math.abs(state.scale);
      // Size the box itself so video controls aren't magnified with the content.
      const wpx = width * size, hpx = height * size;
      if (lastWidth !== wpx) element.style.width = `${wpx}px`;
      if (lastHeight !== hpx) element.style.height = `${hpx}px`;
      lastWidth = wpx;
      lastHeight = hpx;
      const flip = state.scale < 0 ? " scale(-1)" : "";
      // Chromium sizes native video controls using the previous box for percentage translations.
      const center = element.id === "video"
        ? `translate(${-wpx / 2}px, ${-hpx / 2}px)`
        : "translate(-50%, -50%)";
      const transform = `${center} rotate(${state.rotation}deg)${flip}`;
      if (lastTransform !== transform) element.style.transform = transform;
      lastTransform = transform;
    };

    const zoom = (step) => {
      layout(step);
      onZoom(state.scale);
    };

    const rotate = (direction) => {
      state.rotation = (state.rotation + direction * 90 + 360) % 360;
      layout();
    };

    layout();
    return {
      zoom,
      rotate,
      resize: () => layout(),
    };
  };

  const move = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const element = e.currentTarget;
    const startX = element.offsetLeft - e.clientX;
    const startY = element.offsetTop - e.clientY;
    document.onmousemove = (event) => {
      event.preventDefault();
      element.style.left = startX + event.clientX + "px";
      element.style.top = startY + event.clientY + "px";
    };
    document.onmouseup = () => {
      document.onmouseup = null;
      document.onmousemove = null;
    };
  };

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const compareNames = (a, b) =>
    collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const comparisons = {
    newest: (a, b) => b.modified - a.modified || compareNames(a, b),
    oldest: (a, b) => a.modified - b.modified || compareNames(a, b),
    nameAsc: compareNames,
    nameDesc: (a, b) => compareNames(b, a),
    largest: (a, b) => b.size - a.size || compareNames(a, b),
    smallest: (a, b) => a.size - b.size || compareNames(a, b),
  };

  const lowerBound = (files, file, compare) => {
    let low = 0, high = files.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (compare(files[mid], file) < 0) low = mid + 1;
      else high = mid;
    }
    return low;
  };

  const format = (file) => MEDIA_FORMATS.get(path.extname(file.name).toLowerCase());
  const mediaKind = (file) => format(file)?.kind ?? "image";
  const mediaURL = (folder, file) => {
    const url = pathToFileURL(path.join(folder, file.name));
    // A replacement at the same path must not reuse the previously decoded image.
    return file.version ? `${url}?v=${encodeURIComponent(file.version)}` : url;
  };

  const preloads = new Map();
  const cancelPrefetch = (keep) => {
    for (const [url, image] of preloads) {
      if (keep?.has(url)) continue;
      if (image) {
        image.onload = image.onerror = null;
        // Removing src on a detached Image leaves Chromium's broken-image subtree alive.
        // Cancel the request with a valid transparent pixel instead.
        image.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
      }
      preloads.delete(url);
    }
  };

  const takePrefetch = (url) => {
    const image = preloads.get(url);
    preloads.delete(url);
    if (image) image.fetchPriority = "high";
    return image;
  };

  const prefetch = (files, index, folder, direction) => {
    if (index < 0 || files.length < 2) return cancelPrefetch();
    const wanted = new Set();
    for (const step of [direction, -direction]) {
      const neighbor = files[(index + files.length + step) % files.length];
      // Detached players can keep a file open after the visible player releases it.
      if (format(neighbor)?.kind !== "image" || neighbor.size > 12 * 1024 * 1024) continue;
      wanted.add(mediaURL(folder, neighbor));
    }
    cancelPrefetch(wanted);
    const [preferred] = wanted;
    for (const url of wanted) {
      if (preloads.has(url)) continue;
      const image = new Image();
      image.fetchPriority = url === preferred ? "auto" : "low";
      image.decoding = "async";
      preloads.set(url, image);
      image.onload = image.onerror = () => {
        // Keep just the URL after completion so a refresh doesn't restart this load.
        if (preloads.get(url) === image) preloads.set(url, null);
      };
      image.src = url;
    }
  };

  const fileError = (code) => {
    switch (code) {
      case "ENOENT":
      case "ENOTDIR": return "File not found. It may have been moved or deleted.";
      case "EACCES":
      case "EPERM": return "Access denied. Check the file permissions.";
      case "EBUSY": return "The file is in use by another application.";
      case "NOT_FILE": return "This is not a regular file.";
      case "EMPTY": return "The file is empty.";
      case "ENODEV":
      case "ENXIO":
      case "EIO":
      case "ESTALE":
      case "ENETUNREACH":
      case "ETIMEDOUT": return "Storage unavailable. Reconnect the drive or network share.";
      default: return `Could not read the file (${code}).`;
    }
  };

  const decodeError = ({ file, kind, element }) => {
    const candidate = format(file);
    if (kind === "image") {
      return candidate?.kind === "image"
        ? "Cannot decode this image. It may be damaged or use an unsupported encoding."
        : "Unsupported image format or invalid image data.";
    }
    const label = kind === "video" ? "Video" : "Audio";
    switch (element.error?.code) {
      case 1: return "Playback was interrupted.";
      case 2: return `${label} read failed. Check the drive or network connection.`;
      case 3: return `${label} decoding failed. The data may be damaged.`;
      case 4:
        // MIME support is advisory: some MOV files play despite an empty canPlayType result.
        if (candidate?.kind === kind && element.canPlayType(candidate.mime) === "") {
          return `Unsupported ${kind} format (${candidate.mime}) in this viewer.`;
        }
        return `Unsupported ${kind} format or codec, or invalid ${kind} data.`;
      default: return `Could not load this ${kind}.`;
    }
  };

  return {
    transform, mediaSize, move, comparisons, lowerBound, mediaKind, mediaURL,
    prefetch, takePrefetch, cancelPrefetch, fileError, decodeError,
  };
})();
