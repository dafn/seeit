const video = document.querySelector("video");
const controls = document.querySelector("fieldset");
const start = document.getElementById("start");
const end = document.getElementById("end");
const selection = document.getElementById("selection");
const playhead = document.getElementById("playhead");
const position = document.getElementById("position");
const preview = document.getElementById("preview");
const save = document.getElementById("save");
const statusEl = document.getElementById("status");
let keys;
let duration;
let previewing = false;
let frame;

function time(seconds) {
  const ms = Math.round(seconds * 1000);
  const minutes = String(Math.floor(ms / 60000)).padStart(2, "0");
  const remainder = ((ms % 60000) / 1000).toFixed(3).padStart(6, "0");
  return `${minutes}:${remainder}`;
}

function status(message, error = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", error);
}

function showRange() {
  const from = start.valueAsNumber, to = end.valueAsNumber;
  start.ariaValueText = document.getElementById("start-time").textContent = time(from);
  end.ariaValueText = document.getElementById("end-time").textContent = time(to);
  document.getElementById("length").textContent = time(to - from);
  selection.style.left = `${100 * from / duration}%`;
  selection.style.right = `${100 * (1 - to / duration)}%`;
  save.disabled = from === 0 && to === duration;
  status(keys.length === 1
    ? "Only one keyframe. You can shorten the end of this video."
    : "Drag the handles or mark the current time. Start snaps back to a keyframe.");
}

function markStart(value) {
  video.pause();
  start.value = keys.findLast((key) => key <= value && key < end.valueAsNumber);
  video.currentTime = start.valueAsNumber;
  showRange();
}

function markEnd(value) {
  video.pause();
  end.value = Math.min(duration, Math.max(start.valueAsNumber + 0.001, value));
  video.currentTime = end.valueAsNumber;
  showRange();
}

start.oninput = () => markStart(start.valueAsNumber);
end.oninput = () => markEnd(end.valueAsNumber);
start.onkeydown = (event) => {
  if (!["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(event.code)) return;
  event.preventDefault();
  const step = event.code === "ArrowLeft" || event.code === "ArrowDown" ? -1 : 1;
  const key = keys[keys.indexOf(start.valueAsNumber) + step];
  if (key !== undefined) markStart(key);
};
document.getElementById("mark-start").onclick = () => markStart(video.currentTime);
document.getElementById("mark-end").onclick = () => markEnd(video.currentTime);
document.getElementById("reset").onclick = () => {
  end.value = duration;
  markStart(0);
};

function updatePlayhead() {
  position.textContent = time(video.currentTime);
  playhead.style.left = `${100 * video.currentTime / duration}%`;
  if (previewing && video.currentTime >= end.valueAsNumber) {
    video.pause();
    video.currentTime = end.valueAsNumber;
  }
  if (!video.paused) frame = requestAnimationFrame(updatePlayhead);
}

video.onplay = updatePlayhead;
video.onpause = () => {
  previewing = false;
  preview.textContent = "Preview clip";
  cancelAnimationFrame(frame);
};
video.onseeked = () => {
  if (video.paused) updatePlayhead();
};
preview.onclick = async () => {
  if (previewing) return video.pause();
  video.currentTime = start.valueAsNumber;
  previewing = true;
  preview.textContent = "Pause clip";
  try {
    await video.play();
  } catch (error) {
    if (error.name !== "AbortError") status(`Cannot preview: ${error.message}`, true);
  }
};

save.onclick = async () => {
  video.pause();
  controls.disabled = true;
  status("Saving a copy without re-encoding...");
  try {
    const saved = await trimVideo.save(start.valueAsNumber, end.valueAsNumber);
    if (saved) status(`Saved ${saved}`);
    else showRange();
  } catch (error) {
    status(`Could not save: ${error.message}`, true);
  } finally {
    controls.disabled = Boolean(video.error);
  }
};

document.onkeydown = (event) => {
  if (event.repeat || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
  if (event.code === "Escape" && !document.fullscreenElement) return window.close();
  if (controls.disabled) return;
  if (event.code === "KeyI") markStart(video.currentTime);
  if (event.code === "KeyO") markEnd(video.currentTime);
};

async function load() {
  try {
    const source = await trimVideo.source();
    document.title = `Trim video - ${source.name}`;
    video.muted = source.muted;
    video.onerror = () => {
      controls.disabled = true;
      status("Cannot load this video. Check the file and reopen the trimmer.", true);
    };
    const ready = new Promise((resolve) => {
      video.onloadedmetadata = () => {
        duration = video.duration;
        video.currentTime = source.position;
        resolve();
      };
    });
    video.src = source.url;
    [keys] = await Promise.all([trimVideo.keyframes(), ready]);
    if (video.error) return;
    start.max = end.max = duration;
    end.value = duration;
    showRange();
    controls.disabled = false;
  } catch (error) {
    status(`Cannot trim this video: ${error.message}`, true);
  }
}

load();
