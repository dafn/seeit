const fs = require("fs/promises");
const path = require("path");
const { MEDIA_FORMATS, MAX_FOLDER_CHANGES } = require("./constants");
const recycleBin = require("./recycle-bin");

function fileIdentity(entry) {
  return `${entry.dev}:${entry.ino}:${entry.birthtimeNs}:${entry.size}:${entry.mtimeNs}`;
}

function version(entry) {
  return `${fileIdentity(entry)}:${entry.ctimeNs}`;
}

// Only inspect the selected file, never the contents of every folder entry.
function detectKind(bytes) {
  const header = bytes.toString("latin1");
  const signature = header.slice(0, 4);
  if (["\x89PNG", "GIF8", "\x00\x00\x01\x00", "\x00\x00\x02\x00"].includes(signature) ||
      header.startsWith("\xff\xd8\xff") || header.startsWith("BM") ||
      header.startsWith("\xff\x0a") || header.slice(4, 8) === "JXL ") return "image";
  if (signature === "RIFF") {
    if (header.slice(8, 12) === "WEBP") return "image";
    if (header.slice(8, 12) === "WAVE") return "audio";
  }
  if (header.slice(4, 8) === "ftyp") {
    const brand = header.slice(8, 12);
    if (brand === "avif" || brand === "avis") return "image";
    if (brand === "M4A ") return "audio";
    return "video";
  }
  if (signature === "OggS" || signature === "\x1a\x45\xdf\xa3") {
    // Ogg and Matroska can contain audio, video or both. Let Chromium inspect tracks.
    return "video";
  }
  if (signature === "fLaC" || header.startsWith("ID3") ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return "audio";
  return null;
}

async function inspectMedia(openedFile, name) {
  const target = mediaPath(openedFile, name);
  try {
    const entry = await fs.lstat(target, { bigint: true });
    if (!entry.isFile()) return { code: "NOT_FILE" };
    if (entry.size === 0n) return { code: "EMPTY" };
    const handle = await fs.open(target, "r");
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(32), 0, 32, 0);
      return { version: version(entry), kind: detectKind(buffer.subarray(0, bytesRead)) };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!error.code) throw error;
    return { code: error.code };
  }
}

async function listMedia(openedFile, signal, changes) {
  const folder = path.dirname(openedFile);
  const original = path.basename(openedFile);
  let names;
  if (changes == null) {
    const items = await fs.readdir(folder, { withFileTypes: true });
    names = items.filter((item) => item.isFile() &&
      (MEDIA_FORMATS.has(path.extname(item.name).toLowerCase()) ||
        (process.platform === "win32" ? item.name.toLowerCase() === original.toLowerCase() : item.name === original)))
      .map((item) => item.name);
  } else {
    if (!Array.isArray(changes) || changes.length > MAX_FOLDER_CHANGES) {
      throw new Error("Invalid folder change list.");
    }
    names = [...new Set(changes)];
    for (const name of names) mediaPath(openedFile, name);
  }
  const entries = [];
  async function readEntry(name) {
    try {
      const entry = await fs.lstat(path.join(folder, name), { bigint: true });
      if (!entry.isFile()) return null;
      return {
        name,
        version: version(entry),
        // A rename can change ctime. Do not infer renames for ambiguous hard links.
        identity: entry.ino && entry.nlink === 1n ? fileIdentity(entry) : null,
        modified: Number(entry.mtimeMs),
        size: Number(entry.size),
      };
    } catch (error) {
      if (error.code === "ENOENT") return null; // Moved during the scan.
      if (error.code === "EACCES" || error.code === "EPERM") {
        console.warn("Skipping inaccessible file:", error.message);
        return null;
      }
      throw error;
    }
  }
  // Do not keep queuing filesystem work for a superseded or closed viewer.
  for (let offset = 0; offset < names.length; offset += 32) {
    signal?.throwIfAborted();
    entries.push(...await Promise.all(names.slice(offset, offset + 32).map(readEntry)));
  }
  signal?.throwIfAborted();
  // A disconnected folder is not a series of individual deletions.
  if (changes && entries.includes(null)) await fs.stat(folder);
  return entries.filter(Boolean);
}

function mediaPath(openedFile, fileName) {
  if (!openedFile || typeof fileName !== "string" || !fileName) {
    throw new Error("No media file is selected.");
  }

  const folder = path.dirname(openedFile);
  const target = path.resolve(folder, fileName);
  if (
    path.dirname(target) !== folder ||
    path.basename(target) !== fileName ||
    (process.platform === "win32" && fileName.includes(":"))
  ) {
    throw new Error("The file must be directly inside the opened folder.");
  }

  // Directly opened media can have extensions not listed for navigation.
  if (path.relative(openedFile, target) && !MEDIA_FORMATS.has(path.extname(fileName).toLowerCase())) {
    throw new Error("The file is not a supported media item.");
  }
  return target;
}

async function checkMedia(target, expectedVersion) {
  // lstat checks the entry itself, not the destination of a symbolic link.
  const entry = await fs.lstat(target, { bigint: true });
  if (!entry.isFile()) {
    throw new Error("Only regular files can be deleted.");
  }
  if (!expectedVersion || version(entry) !== expectedVersion) {
    throw new Error("This file changed. Review the updated media before deleting it.");
  }
  return entry;
}

// Shared across viewer windows, including while a native operation is pending.
const pending = new Set();
async function withFileLock(target, operation) {
  const key = process.platform === "win32" ? target.toLowerCase() : target;
  if (pending.has(key)) throw new Error("Another window is updating this file.");
  pending.add(key);
  try {
    return await operation();
  } finally {
    pending.delete(key);
  }
}

async function trashMedia(openedFile, fileName, shell, expectedVersion, signal, confirmPermanent) {
  const target = mediaPath(openedFile, fileName);
  return withFileLock(target, async () => {
    const entry = await checkMedia(target, expectedVersion);
    signal?.throwIfAborted();
    try {
      await shell.trashItem(target);
    } catch (error) {
      if (!confirmPermanent || error.message !== "Failed to perform delete operation") throw error;
      signal?.throwIfAborted();
      if (!await recycleBin.isUnavailable(target, signal)) throw error;

      // Keep the file lock through the second prompt, but check for external replacements too.
      await checkMedia(target, expectedVersion);
      signal?.throwIfAborted();
      if (await confirmPermanent(target) !== true) return { removed: false };
      await checkMedia(target, expectedVersion);
      signal?.throwIfAborted();
      await fs.unlink(target);
      return { removed: true };
    }
    return { removed: true, record: { target, identity: fileIdentity(entry) } };
  });
}

module.exports = { trashMedia, inspectMedia, listMedia, fileIdentity, version, mediaPath, checkMedia, withFileLock };
