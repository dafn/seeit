const path = require("path");
const { fileURLToPath } = require("url");

const switchesWithValue = new Set([
  "--user-data-dir", "--profile-directory", "--lang", "--log-file",
  "--original-process-start-time", "--remote-debugging-port", "--js-flags",
  "-NSDocumentRevisionsDebugMode", "-ApplePersistenceIgnoreState",
]);

function fileArgs(argv, cwd, defaultApp) {
  const files = [];
  let options = true;
  let skipAppPath = defaultApp;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (options && arg === "--") {
      options = false;
      continue;
    }
    if (options && arg.startsWith("-")) {
      if (switchesWithValue.has(arg) && argv[i + 1] && !argv[i + 1].startsWith("-")) i++;
      continue;
    }
    if (!arg) continue;
    if (skipAppPath) {
      skipAppPath = false;
      continue;
    }
    if (/^file:/i.test(arg)) {
      try {
        files.push(fileURLToPath(arg));
      } catch (error) {
        console.warn("Cannot open file URL:", error.message);
      }
    } else {
      files.push(path.resolve(cwd, arg));
    }
  }
  return files;
}

// Electron's work areas, window bounds and content bounds all use DIPs.
function centeredBounds(area, width, height, frameWidth = 0, frameHeight = 0) {
  const scale = Math.min(1, (area.width - frameWidth) / width, (area.height - frameHeight) / height);
  const w = Math.min(area.width, Math.max(128, Math.round(width * scale) + frameWidth));
  const h = Math.min(area.height, Math.max(128, Math.round(height * scale) + frameHeight));
  return {
    x: area.x + Math.floor((area.width - w) / 2),
    y: area.y + Math.floor((area.height - h) / 2),
    width: w,
    height: h,
  };
}

function visibleBounds(area, bounds) {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    width,
    height,
  };
}

module.exports = { fileArgs, centeredBounds, visibleBounds };
