const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { trashMedia, version, fileIdentity, listMedia, inspectMedia } = require("../src/js/trash");
const recycleBin = require("../src/js/recycle-bin");
const restoreMedia = require("../src/js/restore");

const openedFile = path.resolve("photos", "first.avif");
const entry = {
  dev: 2n, ino: 42n, birthtimeNs: 1n, mtimeNs: 10n, ctimeNs: 12n, size: 99n,
  isFile: () => true,
};
const original = version(entry);

test("folder listing and deletion agree on supported mixed-case media extensions", async (t) => {
  const included = ["a.AVIF", "b.JFIF", "c.jpe", "d.JXL", "e.apng", "f.WebP",
    "g.MKV", "h.3gp", "i.MOV", "j.mp3", "k.WAV", "l.FLAC", "m.AAC", "n.m4a",
    "o.OGA", "p.opus", "q.weba", "r.mka"];
  const names = [...included, "notes.txt", "skip.tiff", "raw.heic"];
  t.mock.method(fs, "readdir", async () => names.map((name) => ({ name, isFile: () => true })));
  t.mock.method(fs, "lstat", async () => entry);
  const shell = { trashItem: t.mock.fn() };
  const files = await listMedia(openedFile);
  assert.deepEqual(files.map(({ name }) => name), included);
  for (const file of files) await trashMedia(openedFile, file.name, shell, file.version);
  assert.equal(shell.trashItem.mock.callCount(), included.length);
});

test("named updates check only changed entries and apply the same folder and file restrictions", async (t) => {
  const read = t.mock.method(fs, "readdir", async () => assert.fail("unexpected full scan"));
  const stat = t.mock.method(fs, "lstat", async (target) =>
    target.endsWith("link.jpg") ? { isFile: () => false } : entry);
  t.mock.method(fs, "stat", async () => ({}));
  const files = await listMedia(openedFile, undefined, ["new.jpg", "link.jpg", "new.jpg"]);
  assert.deepEqual(files.map((file) => file.name), ["new.jpg"]);
  await assert.rejects(listMedia(openedFile, undefined, ["../other.jpg"]), /directly inside/);
  await assert.rejects(listMedia(openedFile, undefined, ["notes.txt"]), /not a supported/);
  assert.equal(stat.mock.callCount(), 2);
  assert.equal(read.mock.callCount(), 0);
});

test("direct files without an extension are classified from a bounded header read", async (t) => {
  const target = path.resolve("photos", "unlabeled");
  t.mock.method(fs, "lstat", async () => entry);
  const close = t.mock.fn();
  const headers = [
    ["RIFF0000WAVE", "audio"], ["RIFF0000WEBP", "image"], ["fLaC", "audio"],
    ["0000ftypavif", "image"], ["0000ftypM4A ", "audio"], ["0000ftypisom", "video"],
    ["\x1a\x45\xdf\xa3", "video"], ["unrecognized", null],
  ];
  let data;
  t.mock.method(fs, "open", async () => ({
    async read(buffer, offset, length, position) {
      assert.equal(position, 0);
      assert.ok(length <= 32);
      return { bytesRead: buffer.write(data, offset, length, "latin1"), buffer };
    },
    close,
  }));
  for (const [header, expected] of headers) {
    data = header;
    assert.equal((await inspectMedia(target, "unlabeled")).kind, expected);
  }
  assert.equal(close.mock.callCount(), headers.length);
});

test("trashes the opened file or a media neighbor using its absolute path", async (t) => {
  t.mock.method(fs, "lstat", async () => entry);
  const moved = [];
  const shell = { trashItem: async (file) => moved.push(file) };

  await trashMedia(openedFile, "first.avif", shell, original);
  await trashMedia(openedFile, "next #1.JPG", shell, original);
  assert.deepEqual(moved, [openedFile, path.resolve("photos", "next #1.JPG")]);
});

test("rejects requests for paths, missing selections and unrelated files", async (t) => {
  t.mock.method(fs, "lstat", async () => entry);
  const shell = { trashItem: t.mock.fn() };
  await assert.rejects(trashMedia(null, "photo.jpg", shell, original));
  for (const name of [
    null, "", ".", "..", openedFile, path.join("..", "other.jpg"),
    path.join("subfolder", "photo.jpg"), "notes.txt",
  ]) {
    await assert.rejects(trashMedia(openedFile, name, shell, original));
  }
  assert.equal(shell.trashItem.mock.callCount(), 0);
});

test("does not follow links or trash directories with media extensions", async (t) => {
  t.mock.method(fs, "lstat", async (file) => ({
    isFile: () => false,
    isSymbolicLink: () => file.endsWith("link.jpg"),
    isDirectory: () => file.endsWith("album.jpg"),
  }));
  const shell = { trashItem: t.mock.fn() };
  for (const name of ["link.jpg", "album.jpg"]) {
    await assert.rejects(trashMedia(openedFile, name, shell, original), /regular files/);
  }
  assert.equal(shell.trashItem.mock.callCount(), 0);
});

test("reports trash failures without retrying or permanently deleting", async (t) => {
  t.mock.method(fs, "lstat", async () => entry);
  const failure = new Error("Recycle Bin unavailable");
  const shell = { trashItem: t.mock.fn(async () => { throw failure; }) };
  await assert.rejects(trashMedia(openedFile, "first.avif", shell, original), failure);
  assert.equal(shell.trashItem.mock.callCount(), 1);
});

test("a failed Windows bin query only permits a fallback when the drive's bin is missing", async (t) => {
  const target = "X:\\photos\\one.jpg";
  const check = (status) => recycleBin.isUnavailable(target, undefined, async () => status);
  const stat = t.mock.method(fs, "lstat", async () => ({}));
  assert.equal(await check("00000000"), false);
  await assert.rejects(check("80070005"), /Could not check/);
  assert.equal(stat.mock.callCount(), 0);
  assert.equal(await check("80004005"), false);
  assert.equal(stat.mock.calls[0].arguments[0], "X:\\$Recycle.Bin");
  stat.mock.mockImplementation(async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); });
  await assert.rejects(check("80004005"), { code: "EACCES" });
  stat.mock.mockImplementation(async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); });
  assert.equal(await check("80004005\r\n"), true);
});

test("a working bin, an inconclusive check or an aborted shell operation never offers deletion", async (t) => {
  t.mock.method(fs, "lstat", async () => entry);
  const unlink = t.mock.method(fs, "unlink", async () => {});
  const unavailable = t.mock.method(recycleBin, "isUnavailable", async () => false);
  const confirm = t.mock.fn(async () => true);
  const failure = new Error("Failed to perform delete operation");
  const shell = { trashItem: async () => { throw failure; } };
  const remove = () => trashMedia(openedFile, "first.avif", shell, original, undefined, confirm);

  await assert.rejects(remove(), failure);
  unavailable.mock.mockImplementation(async () => { throw new Error("Query failed"); });
  await assert.rejects(remove(), /Query failed/);
  shell.trashItem = async () => { throw new Error("Operation was aborted"); };
  await assert.rejects(remove(), /aborted/);
  assert.equal(unavailable.mock.callCount(), 2);
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(unlink.mock.callCount(), 0);
});

test("permanent deletion holds the lock and rechecks the file and viewer after confirmation", async (t) => {
  let actual = entry;
  t.mock.method(fs, "lstat", async () => actual);
  const unlink = t.mock.method(fs, "unlink", async () => {});
  t.mock.method(recycleBin, "isUnavailable", async () => true);
  const shell = { trashItem: async () => { throw new Error("Failed to perform delete operation"); } };
  const controller = new AbortController();
  const remove = (confirm) => trashMedia(openedFile, "first.avif", shell, original, controller.signal, confirm);

  await assert.rejects(remove(async () => {
    await assert.rejects(remove(), /Another window/);
    actual = { ...entry, ino: 99n };
    return true;
  }), /changed/);
  actual = entry;
  await assert.rejects(remove(async () => {
    controller.abort();
    return true;
  }), { name: "AbortError" });
  assert.equal(unlink.mock.callCount(), 0);
});

test("ignores non-files and rejects replacements and missing files after scanning", async (t) => {
  t.mock.method(fs, "readdir", async () => [
    { name: "folder.jpg", isFile: () => false },
    { name: "first.avif", isFile: () => true },
  ]);
  let actual = entry;
  t.mock.method(fs, "lstat", async () => {
    if (!actual) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return actual;
  });
  const shell = { trashItem: t.mock.fn() };
  const files = await listMedia(openedFile);
  assert.deepEqual(files.map((file) => file.name), ["first.avif"]);
  const remove = () => trashMedia(openedFile, files[0].name, shell, files[0].version);
  actual = { ...entry, ino: 43n };
  await assert.rejects(remove(), /changed/);
  actual = null;
  await assert.rejects(remove(), { code: "ENOENT" });
  assert.equal(shell.trashItem.mock.callCount(), 0);
});

test("closing a viewer before the final file check finishes cancels recycling", async (t) => {
  const check = Promise.withResolvers();
  t.mock.method(fs, "lstat", () => check.promise);
  const shell = { trashItem: t.mock.fn() };
  const controller = new AbortController();
  const pending = trashMedia(openedFile, "first.avif", shell, original, controller.signal);
  controller.abort();
  check.resolve(entry);
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(shell.trashItem.mock.callCount(), 0);
});

test("two windows cannot trash the same file concurrently", async (t) => {
  t.mock.method(fs, "lstat", async () => entry);
  const pending = Promise.withResolvers();
  const shell = { trashItem: t.mock.fn(() => pending.promise) };
  const first = trashMedia(openedFile, "first.avif", shell, original);
  await assert.rejects(trashMedia(openedFile, "first.avif", shell, original), /Another window/);
  pending.resolve();
  await first;
  assert.equal(shell.trashItem.mock.callCount(), 1);
});

test("undo selects the exact recycled file and refuses ambiguous or occupied destinations", async (t) => {
  const record = { target: openedFile, identity: fileIdentity(entry) };
  const bin = new Map([["older", { ...entry, ino: 15n }], ["newer", { ...entry, ctimeNs: 21n }]]);
  t.mock.method(fs, "lstat", async (name) => {
    if (bin.has(name)) return bin.get(name);
    throw Object.assign(new Error("missing"), { code: "ENOENT" });
  });
  const restored = [];
  const items = async (target, candidate) => {
    if (!candidate) return [...bin.keys()];
    restored.push(candidate);
    bin.set(target, bin.get(candidate));
  };
  bin.set("ambiguous", entry);
  await assert.rejects(restoreMedia(record, items), /exact file/);
  bin.delete("ambiguous");
  assert.equal(await restoreMedia(record, items), "first.avif");
  await assert.rejects(restoreMedia(record, items), /already exists/);
  assert.deepEqual(restored, ["newer"]);
});
