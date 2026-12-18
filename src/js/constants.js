// Extensions select a decoder, not a guarantee that the codec is playable.
const MEDIA_FORMATS = new Map();
for (const [kind, mime, extensions, muxer] of [
  ["image", "image/jpeg", "jpg jpeg jpe jfif jif jfi pjpeg pjp"],
  ["image", "image/png", "png apng"],
  ["image", "image/gif", "gif"],
  ["image", "image/bmp", "bmp"],
  ["image", "image/webp", "webp"],
  ["image", "image/avif", "avif avifs"],
  ["image", "image/jxl", "jxl"],
  ["image", "image/svg+xml", "svg"],
  ["image", "image/x-icon", "ico cur"],
  ["video", "video/webm", "webm", "webm"],
  ["video", "video/mp4", "mp4 m4v", "mp4"],
  ["video", "video/quicktime", "mov qt", "mov"],
  ["video", "video/ogg", "ogg ogv", "ogg"],
  ["video", "video/x-matroska", "mkv", "matroska"],
  ["video", "video/3gpp", "3gp 3gpp", "3gp"],
  ["audio", "audio/mpeg", "mp3"],
  ["audio", "audio/wav", "wav wave"],
  ["audio", "audio/flac", "flac"],
  ["audio", "audio/aac", "aac adts"],
  ["audio", "audio/mp4", "m4a mp4a"],
  ["audio", "audio/ogg", "oga opus"],
  ["audio", "audio/webm", "weba"],
  ["audio", "audio/x-matroska", "mka"],
]) {
  for (const extension of extensions.split(" ")) {
    MEDIA_FORMATS.set(`.${extension}`, { kind, mime, muxer });
  }
}

const SORT_OPTIONS = {
  newest: "Date modified - Newest first",
  oldest: "Date modified - Oldest first",
  nameAsc: "Filename - A to Z",
  nameDesc: "Filename - Z to A",
  largest: "File size - Largest first",
  smallest: "File size - Smallest first",
};

const MAX_FOLDER_CHANGES = 128;

// CommonJS export for the main process; in the renderer (no `module`)
// the consts above stay as globals shared by the classic scripts.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    MEDIA_FORMATS,
    MAX_FOLDER_CHANGES,
    SORT_OPTIONS,
  };
}
