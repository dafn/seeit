const fs = require("fs/promises");
const path = require("path");
const { setTimeout: wait } = require("timers/promises");
const { fileIdentity, withFileLock } = require("./trash");
const { shellItems } = require("./recycle-bin");

async function inspect(file) {
  try {
    return await fs.lstat(file, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function restoreMedia({ target, identity }, items = shellItems, signal) {
  return withFileLock(target, async () => {
    signal?.throwIfAborted();
    if (await inspect(target)) throw new Error("A file already exists at the original location.");
    const matches = [];
    for (const candidate of await items(target, "", signal)) {
      signal?.throwIfAborted();
      const entry = await inspect(candidate);
      // Moving a file changes ctime, but preserves its volume, file ID and content metadata.
      if (entry?.isFile() && entry.ino !== 0n && fileIdentity(entry) === identity) {
        matches.push(candidate);
      }
    }
    if (matches.length !== 1) {
      throw new Error("Could not identify the exact file in the Recycle Bin.");
    }
    if (await inspect(target)) throw new Error("The original location is now occupied.");
    signal?.throwIfAborted();
    // Once handed to Explorer, finish verifying the move even if the viewer reloads.
    await items(target, matches[0]);
    for (let attempt = 0; attempt < 50; attempt++) {
      const restored = await inspect(target);
      if (restored?.isFile() && fileIdentity(restored) === identity) return path.basename(target);
      if (restored) break;
      await wait(100);
    }
    throw new Error("Could not verify the restored file. Check the Recycle Bin.");
  });
}

module.exports = restoreMedia;
