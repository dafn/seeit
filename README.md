# seeit

## Opening files and windows

Open one or more files to get a separate viewer for each. Launching seeit
without a file opens an empty window. From a development checkout, use
`pnpm start "photo 1.jpg" clip.mp4`. Relative paths are resolved from the
launching process's working directory, even when seeit is already running.

New windows center on the monitor under the mouse pointer and fit its
available work area. You can move and maximize them on larger monitors.
On Wayland, the compositor may choose the position instead.

Press **Tab** to maximize or restore and **Escape** to close the current
window. Closing the last window quits seeit.

## Media support

seeit uses Electron's native Chromium decoders. No external player or codec
pack is required. Folder navigation recognizes:

- **Images:** JPEG (including JFIF and JPE), PNG/APNG, GIF, WebP, AVIF,
  JPEG XL, BMP, SVG and ICO/CUR. Animated images use native image playback.
- **Video:** MP4/M4V, WebM, MOV, Ogg, Matroska (MKV) and 3GP. Videos start
  muted and loop. The playback controls span the full width of the fitted video.
- **Audio:** MP3, WAV, FLAC, AAC, M4A, Ogg/Opus, WebM audio and Matroska
  audio. Audio and audio-only videos start **paused**. Use the native player
  controls to play or seek.

Press **Space** to play or pause the current video or audio file, and **M**
to mute or unmute it. After clicking the player controls, **Left / Right**
still browse files.

Actual playback depends on the file's codecs and the installed Electron
runtime. Unsupported formats such as TIFF are not included in browsing.
When opening a file directly, seeit checks common file signatures, so it
can recognize many files with a missing or incorrect extension. It does not
read the contents of every file during folder indexing.

## Trimming a video

Press **T** on a loaded video to open a separate trim window. The viewer
pauses while you edit and resumes when you close the window if it was playing.

1. Drag the two handles to select the part to keep, or seek in the player
   and press **I** to set the start and **O** to set the end.
2. Choose **Preview clip** to play the selection. **Reset** restores the
   full range.
3. Choose **Save copy** and pick a new filename with the original extension.
   The original and any other existing files are never overwritten.

seeit copies the encoded video and audio without re-encoding or resizing.
Viewer zoom, rotation and mute settings do not affect the saved clip.
The start snaps back to the preceding keyframe, shown in the editor. If
there's only one keyframe, you can shorten the end only. The final duration
may differ slightly from the preview because packets are copied whole.
Container metadata may change. Trimming requires a recognized video extension
and streams that FFmpeg can copy into that container.

FFmpeg is bundled; no separate installation is needed. For development and
packaging, keep pnpm's optional dependencies enabled. The platform packages
are listed explicitly so electron-builder includes the native executable
outside the app archive. The bundled [FFmpeg](https://ffmpeg.org/) builds
are GPL-3.0-or-later; the platform package includes `LICENSE` and
`BUILDINFO.json` with build and source details.

## Browsing and sorting

Use **Left / Right** or the mouse **Back / Forward** buttons to browse the
folder. Navigation wraps at either end. Tap either **Shift** key alone to
show or hide the filename and position, for example `photo2.jpg (3 / 24)`.

A single press opens the next file immediately. Holding an arrow counts
every step but loads previews about every 100 ms. Releasing the key opens
the final selection immediately. Deletion is disabled during repeated steps.

Right-click and open **Shortcuts** to see the viewer's keyboard shortcuts.
Choose **Sort by** below it, or press **O** to open the sort choices directly.
Use the arrow keys and **Enter** to select an order, or **Escape** to cancel.
Sort by modification date (newest first by default), filename or file size,
in either direction. Filename sorting puts `photo2.jpg` before `photo10.jpg`.

Sorting keeps the current media, zoom, rotation and playback intact. New
windows and future sessions use the last saved order.

## Zoom, pan and rotate

- Scroll or press **Up / W** and **Down / S** to zoom around the media center
  in fixed steps of 5% of the fitted size. The indicator shows the percentage
  of the original dimensions for 250 ms after the last zoom input.
- Zoom is unrestricted. At zero the media disappears; below zero it inverts.
- Drag images and videos freely with the left mouse button at any zoom level.
- **A / D** rotate counterclockwise / clockwise by 90 degrees. Media stays
  fitted during rotation and resizing until you zoom manually. After that,
  the viewer preserves the actual zoom percentage.

Opening a different file restores the fitted view. Audio is unaffected.

## Loading and recovery

The selected file opens independently of folder indexing. Slow loads show a
message after 400 ms and time out after 15 seconds. Press **R** to retry the
current load and refresh the folder, or use **Left** / **Right** to continue
once the folder is indexed. A missing startup file is not silently replaced
with another image.

If a drive disconnects, reconnect it and press **R** or refocus the window.
Folder navigation and deletion require a valid folder listing. When Chromium
cannot distinguish damaged data from an unsupported encoding, seeit reports
both possibilities.

Folder changes are batched. When the operating system identifies the changed
files, seeit updates only those entries. It rescans the folder for ambiguous
or large batches, on **R**, and periodically when refocused.

seeit preloads up to two neighboring images, favoring the browsing direction.
It skips preloading during rapid navigation, for neighbors over 12 MiB, and
while displaying an image over 16 megapixels. These limits do not affect the
quality or size of the media you open.

If a viewer crashes, choose **Reload** to reopen its original file or
**Close** to dismiss that window. Other viewers stay open. Reload keeps
the window's Windows undo history but cancels pending deletion approvals.

## Deleting media

Press **Backspace** or **Delete** on loaded media. Check the path in the
confirmation popup, then press **Enter** to move it to the system trash or
**Escape** to cancel. Repeated and modified keypresses are ignored.

Only regular files directly inside the opened folder are eligible. The viewer
checks for replacements before and after confirmation and watches for folder
changes.

On Windows, if recycling fails, seeit checks the drive's Recycle Bin using
Windows PowerShell. If Windows reports it unavailable and the bin folder
is missing (for example, on a removable USB drive), seeit shows a second
warning with the full path. **Cancel** is selected by default. Only
**Delete Permanently** removes the file without recycling it. **This cannot
be undone.** If the bin is available or the check fails, seeit reports the
error instead.

On Windows, **Ctrl+Z** restores the last file recycled in this window and
displays it. Repeat to restore earlier files. The window stays open after the
last file is removed. Closing it clears its undo history, not the Recycle Bin.
Undo uses Windows PowerShell and the Windows Shell. If the destination is
occupied or the exact item cannot be identified, check the Recycle Bin manually.

On other platforms, restore files from the system trash. Deleting the last
file closes the window.