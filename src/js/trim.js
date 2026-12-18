const { execFile } = require("child_process");
const fs = require("fs/promises");
const path = require("path");
const { promisify } = require("util");
const { MEDIA_FORMATS } = require("./constants");
const { checkMedia, withFileLock } = require("./trash");

const run = promisify(execFile);

async function ffmpeg(source, args, signal, start = 0) {
  const binary = require("@seankit/ffmpeg").path;
  if (!binary) throw new Error("The bundled FFmpeg executable is unavailable on this system.");
  const executable = binary.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  try {
    const { stdout } = await run(executable, [
      "-nostdin", "-v", "error", "-xerror", "-n", "-abort_on", "empty_output",
      "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,ogg",
      ...(start ? ["-ss", start.toFixed(6)] : []), "-i", source, ...args,
    ], { signal, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    if (error.stderr) throw new Error(error.stderr.trim(), { cause: error });
    throw error;
  }
}

async function readKeyframes({ source, version, signal }) {
  await checkMedia(source, version);
  // Drop non-key packets without decoding. FrameCRC's third column is presentation time.
  const output = await ffmpeg(source, [
    "-map", "0:V:0", "-c", "copy", "-bsf:v",
    "noise=drop=not(key),setts=pts=PTS:dts=DTS:time_base=1/1000000",
    "-f", "framecrc", "pipe:1",
  ], signal);
  const keys = new Set();
  for (const match of output.matchAll(/^0,\s*-?\d+,\s*(-?\d+),/gm)) {
    keys.add(Math.max(0, Number(match[1]) / 1e6));
  }
  if (!keys.size) throw new Error("No video keyframes found.");
  keys.add(0);
  return [...keys].sort((a, b) => a - b);
}

async function saveTrim({ source, version, signal }, destination, start, end) {
  const extension = path.extname(source).toLowerCase();
  const format = MEDIA_FORMATS.get(extension)?.muxer;
  if (!format || path.extname(destination).toLowerCase() !== extension) {
    throw new Error(`Keep the original ${extension} extension.`);
  }
  const exists = "File already exists. Choose a new filename.";
  try {
    await fs.lstat(destination);
    throw new Error(exists);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return withFileLock(source, async () => {
    await checkMedia(source, version);
    signal.throwIfAborted();
    const temp = await fs.mkdtemp(path.join(path.dirname(destination), ".seeit-"));
    const clip = path.join(temp, "clip");
    try {
      // Some demuxers seek one keyframe too far back. Exclude the negative preroll.
      const drop = "noise=drop=lt(pts\\,0)";
      await ffmpeg(source, [
        "-map", "0", "-map_metadata", "0", "-c", "copy", "-t", (end - start).toFixed(6),
        ...(start ? ["-bsf:v", drop, "-bsf:a", drop] : []), "-f", format, clip,
      ], signal, start);
      await checkMedia(source, version);
      signal.throwIfAborted();
      // Publish only a finished clip, never replacing an existing path (even an alias).
      try {
        await fs.link(clip, destination);
      } catch (error) {
        if (!["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"].includes(error.code)) throw error;
        await fs.copyFile(clip, destination, fs.constants.COPYFILE_EXCL);
      }
    } catch (error) {
      if (error.code === "EEXIST") throw new Error(exists);
      throw error;
    } finally {
      await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

module.exports = { readKeyframes, saveTrim };
