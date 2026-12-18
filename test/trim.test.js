const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { path: ffmpeg } = require("@seankit/ffmpeg");
const { inspectMedia } = require("../src/js/trash");
const { readKeyframes, saveTrim } = require("../src/js/trim");

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "seeit-trim-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, "original #1.mp4");
  execFileSync(ffmpeg, [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=25:duration=4",
    "-f", "lavfi", "-i", "sine=duration=4", "-c:v", "libx264", "-g", "50",
    "-sc_threshold", "0", "-c:a", "aac", source,
  ], { windowsHide: true });
  const { version } = await inspectMedia(source, path.basename(source));
  return { source, version, signal: new AbortController().signal, copy: path.join(dir, "copy.mp4") };
}

function packets(file) {
  const output = execFileSync(ffmpeg, [
    "-v", "error", "-i", file, "-map", "0", "-c", "copy", "-f", "framecrc", "pipe:1",
  ], { encoding: "utf8", windowsHide: true });
  const checksums = (id) => output.split("\n").filter((line) => line.startsWith(`${id},`))
    .map((line) => line.split(",")[5].trim());
  return { output, video: checksums(0), audio: checksums(1) };
}

test("a keyframe trim shortens the video and copies the original video and audio packets", async (t) => {
  const session = await fixture(t);
  const original = packets(session.source);
  assert.deepEqual(await readKeyframes(session), [0, 2]);
  await saveTrim(session, session.copy, 2, 3);
  const clip = packets(session.copy);
  assert.match(clip.output, /#dimensions 0: 160x90/);
  assert.ok(clip.video.length >= 25 && clip.video.length <= 28);
  assert.deepEqual(clip.video, original.video.slice(50, 50 + clip.video.length));
  assert.ok(clip.audio.length >= 41 && clip.audio.length <= 45);
  const first = original.audio.indexOf(clip.audio[0]);
  assert.deepEqual(clip.audio, original.audio.slice(first, first + clip.audio.length));
});

test("an export never overwrites the original or another file, or trims a replacement", async (t) => {
  const session = await fixture(t);
  const { source, copy } = session;
  await fs.writeFile(copy, "existing");
  await assert.rejects(saveTrim(session, source, 0, 2), /already exists/);
  await assert.rejects(saveTrim(session, copy, 0, 2), /already exists/);
  assert.equal(await fs.readFile(copy, "utf8"), "existing");
  await assert.rejects(saveTrim(session, `${copy}.mov`, 0, 2), /extension/);
  await fs.writeFile(source, "changed");
  await assert.rejects(saveTrim(session, `${copy}.mp4`, 0, 2), /changed/);
});
