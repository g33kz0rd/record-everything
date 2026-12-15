function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function shortcutLabel(accelerator) {
  return String(accelerator || "")
    .split("+")
    .filter(Boolean)
    .map((part) => (part === "CommandOrControl" || part === "Control" ? "Ctrl" : part))
    .join(" + ");
}

function errorMessage(error) {
  const raw = error?.message || String(error || "Something went wrong.");
  return raw.replace(/^Error invoking remote method '[^']+': /, "");
}

const recordButton = document.querySelector("#record-toggle");
const recordLabel = document.querySelector("#record-label");
const phaseLabel = document.querySelector("#phase-label");
const timerEl = document.querySelector("#timer");
const statusEl = document.querySelector("#status");
const shortcutHint = document.querySelector("#shortcut-hint");
const folderLabel = document.querySelector("#folder-label");
const libraryCount = document.querySelector("#library-count");
const recordingsEl = document.querySelector("#recordings");
const playerBar = document.querySelector("#player-bar");
const playerTitle = document.querySelector("#player-title");
const player = document.querySelector("#player");
const settingsPanel = document.querySelector("#settings-panel");
const settingsForm = document.querySelector("#settings-form");
const settingsStatus = document.querySelector("#settings-status");
const micFill = document.querySelector("#mic-fill");
const speakerFill = document.querySelector("#speaker-fill");

let phase = "idle";
let startedAt = null;
let settings = null;
let items = [];
let playingId = null;
let capture = null;
let cancelRequested = false;
let meterTimer = null;
let micGainNode = null;
let speakerGainNode = null;
const jobs = new Map();
const rowErrors = new Map();
const geminiPrompts = new Map();

function setMeter(kind, level) {
  const el = kind === "mic" ? micFill : speakerFill;
  el.style.width = `${Math.round(Math.max(0, Math.min(1, level)) * 100)}%`;
}

function setStatus(message) {
  statusEl.textContent = message || "";
}

function paintToggle() {
  const recording = phase === "recording" || phase === "stopping";
  recordButton.disabled = phase === "stopping";
  recordButton.classList.toggle("is-recording", phase === "recording");
  recordButton.setAttribute("aria-pressed", phase === "recording" ? "true" : "false");
  recordLabel.textContent = phase === "recording" ? "Stop" : phase === "starting" ? "Starting" : phase === "stopping" ? "Saving" : "Record";
  const labels = { idle: "Ready", starting: "Starting", recording: "Recording", stopping: "Saving" };
  phaseLabel.textContent = labels[phase] || "Ready";
  phaseLabel.classList.toggle("is-hot", recording);
  document.title = phase === "recording" ? "Recording — Record Everything" : "Record Everything";
}

function paintTimer() {
  if ((phase === "recording" || phase === "stopping") && startedAt) {
    timerEl.textContent = formatDuration(Date.now() - startedAt);
  } else if (phase !== "recording") {
    timerEl.textContent = "00:00:00";
  }
}

function sourceLabel(sources) {
  if (!sources) return "";
  if (sources.mic && sources.speakers) return "Microphone + speakers";
  if (sources.mic) return "Microphone only";
  if (sources.speakers) return "Speakers only";
  return "";
}

function renderList() {
  recordingsEl.replaceChildren();
  libraryCount.textContent = items.length === 1 ? "1 recording" : `${items.length} recordings`;
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No recordings in this folder yet. Press Record, or use the tray menu.";
    recordingsEl.appendChild(empty);
    return;
  }
  for (const item of items) recordingsEl.appendChild(renderItem(item));
}

function addButton(parent, label, className, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  if (className) button.className = className;
  button.addEventListener("click", onClick);
  parent.appendChild(button);
  return button;
}

function renderItem(item) {
  const card = document.createElement("article");
  card.className = "card";
  if (item.id === playingId) card.classList.add("is-playing");

  const top = document.createElement("div");
  top.className = "card-top";
  const title = document.createElement("h3");
  title.textContent = item.filename;
  const meta = document.createElement("p");
  meta.className = "meta";
  const bits = [formatWhen(item.createdAt), formatDuration(item.durationMs), formatBytes(item.bytes)];
  const sources = sourceLabel(item.sources);
  if (sources) bits.push(sources);
  meta.textContent = bits.filter(Boolean).join(" · ");
  top.append(title, meta);

  const actions = document.createElement("div");
  actions.className = "card-actions";
  const busy = jobs.has(item.id);
  addButton(actions, "Play", "", () => play(item));
  const transcribe = addButton(actions, item.transcript ? "Transcribe again" : "Transcribe", "", () => send(item, "transcribe"));
  const summarize = addButton(actions, "Summarize", "", () => send(item, "summarize"));
  transcribe.title = "Makes an MP3, copies a transcription prompt, and opens Gemini.";
  summarize.title = "Copies a summary prompt and opens Gemini. Uses the saved transcript when there is one.";
  const prompt = geminiPrompts.get(item.id);
  addButton(actions, "Show file", "", () => window.recorder.showRecording(item.id).catch((error) => rowErrors.set(item.id, errorMessage(error))));
  addButton(actions, "Delete", "danger", () => remove(item));
  if (prompt) addButton(actions, "Copy prompt", "", () => copyText(prompt));
  if (item.transcript) addButton(actions, "Copy transcript", "", () => copyText(item.transcript));
  if (item.summary) addButton(actions, "Copy summary", "", () => copyText(item.summary));
  for (const button of actions.querySelectorAll("button")) {
    if (busy && button.textContent.startsWith("Transcribe") || busy && button.textContent === "Summarize") {
      button.disabled = true;
    }
  }
  transcribe.disabled = busy;
  summarize.disabled = busy;

  card.append(top, actions);
  if (jobs.has(item.id)) {
    const job = document.createElement("p");
    job.className = "job";
    job.textContent = jobs.get(item.id);
    card.append(job);
  }
  if (rowErrors.has(item.id)) {
    const error = document.createElement("p");
    error.className = "status";
    error.textContent = rowErrors.get(item.id);
    card.append(error);
  }
  if (prompt || item.transcript || item.summary) {
    const detail = document.createElement("div");
    detail.className = "detail";
    if (prompt) detail.append(block("Gemini prompt", prompt));
    if (item.transcript) detail.append(block("Transcript", item.transcript));
    if (item.summary) detail.append(block("Summary", item.summary));
    card.append(detail);
  }
  return card;
}

function block(label, text) {
  const wrap = document.createElement("section");
  const heading = document.createElement("h4");
  heading.textContent = label;
  const pre = document.createElement("pre");
  pre.textContent = text;
  wrap.append(heading, pre);
  return wrap;
}

function play(item) {
  playingId = item.id;
  playerTitle.textContent = item.filename;
  playerBar.hidden = false;
  player.src = `recfile://track/?name=${encodeURIComponent(item.filename)}`;
  player.play().catch(() => setStatus("Could not play that recording."));
  renderList();
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus("Copied.");
  } catch (error) {
    setStatus(errorMessage(error));
  }
}

async function remove(item) {
  try {
    const result = await window.recorder.deleteRecording(item.id);
    if (result?.deleted && playingId === item.id) {
      player.pause();
      player.removeAttribute("src");
      player.load();
      playerBar.hidden = true;
      playingId = null;
    }
    await reloadLibrary();
  } catch (error) {
    rowErrors.set(item.id, errorMessage(error));
    renderList();
  }
}

function pcmBytes(pcm) {
  const bytes = new Uint8Array(pcm.byteLength);
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  return bytes;
}

async function decodeToPcm(blob, onPcm) {
  if (typeof window.speechPcm?.createSpeechResampler !== "function") {
    throw new Error("Could not prepare the MP3 converter.");
  }
  const resampler = window.speechPcm.createSpeechResampler();
  const onBuffer = async (audioBuffer) => {
    const pcm = resampler.push(audioBuffer);
    if (pcm.length) await onPcm(pcm);
  };
  if (typeof window.forEachDecodedBuffer === "function") {
    try {
      await window.forEachDecodedBuffer(blob, onBuffer);
    } catch (error) {
      const detail = error?.message || "Could not read the audio.";
      throw new Error(`Could not turn this recording into an MP3. ${detail}`);
    }
  } else if (blob.size > 80 * 1024 * 1024) {
    throw new Error("This recording is too long to convert on this computer.");
  } else {
    const context = new AudioContext();
    try {
      const audio = await context.decodeAudioData(await blob.arrayBuffer());
      await onBuffer(audio);
    } finally {
      await context.close();
    }
  }
  const tail = resampler.flush();
  if (tail.length) await onPcm(tail);
}

async function ensureMp3(item) {
  const started = await window.recorder.mp3Begin(item.id);
  if (started?.fresh) return started.filename;
  try {
    const response = await fetch(`recfile://track/?name=${encodeURIComponent(item.filename)}`);
    if (!response.ok) throw new Error("Could not read that recording.");
    const blob = await response.blob();
    if (blob.size < 64) throw new Error("This recording file is empty.");
    await decodeToPcm(blob, (pcm) => window.recorder.mp3Chunk(item.id, pcmBytes(pcm)));
    const done = await window.recorder.mp3End(item.id);
    return done.filename;
  } catch (error) {
    await window.recorder.mp3Abort(item.id).catch(() => {});
    throw error;
  }
}

async function send(item, kind) {
  const needsFile = kind === "transcribe" || !String(item.transcript || "").trim();
  jobs.set(item.id, needsFile ? "Preparing an MP3…" : "Opening Gemini…");
  rowErrors.delete(item.id);
  renderList();
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    if (needsFile) {
      await ensureMp3(item);
      jobs.set(item.id, "Opening Gemini…");
      renderList();
    }
    const result = await window.recorder.openGemini(item.id, kind);
    if (result?.prompt) geminiPrompts.set(item.id, result.prompt);
    jobs.delete(item.id);
    setStatus(result?.message || "Gemini is open.");
    renderList();
  } catch (error) {
    jobs.delete(item.id);
    rowErrors.set(item.id, errorMessage(error));
    renderList();
  }
}

async function reloadLibrary() {
  settings = await window.recorder.getSettings();
  items = await window.recorder.listRecordings();
  folderLabel.textContent = settings.saveDir;
  shortcutHint.textContent = `Toggle with ${shortcutLabel(settings.shortcut)}, from the tray, or with this button. Closing the window leaves the app running.`;
  renderList();
}

function fillSettings(current) {
  document.querySelector("#save-dir").value = current.saveDir || "";
  document.querySelector("#start-minimized").checked = Boolean(current.startMinimized);
  document.querySelector("#shortcut").value = current.shortcut || "";
  document.querySelector("#mic-gain").value = String(current.micGain ?? 1);
  document.querySelector("#speaker-gain").value = String(current.speakerGain ?? 1);
  document.querySelector("#api-base").value = current.apiBaseUrl || "";
  document.querySelector("#api-key").value = current.apiKey || "";
  document.querySelector("#stt-model").value = current.sttModel || "";
  document.querySelector("#summary-model").value = current.summaryModel || "";
  document.querySelector("#language").value = current.language || "";
  paintGains();
}

function paintGains() {
  document.querySelector("#mic-gain-label").textContent = `${Math.round(Number(document.querySelector("#mic-gain").value) * 100)}%`;
  document.querySelector("#speaker-gain-label").textContent = `${Math.round(Number(document.querySelector("#speaker-gain").value) * 100)}%`;
}

function collectSettings() {
  return {
    saveDir: document.querySelector("#save-dir").value.trim(),
    startMinimized: document.querySelector("#start-minimized").checked,
    shortcut: document.querySelector("#shortcut").value.trim(),
    micGain: Number(document.querySelector("#mic-gain").value),
    speakerGain: Number(document.querySelector("#speaker-gain").value),
    apiBaseUrl: document.querySelector("#api-base").value.trim(),
    apiKey: document.querySelector("#api-key").value,
    sttModel: document.querySelector("#stt-model").value.trim(),
    summaryModel: document.querySelector("#summary-model").value.trim(),
    language: document.querySelector("#language").value.trim(),
  };
}

function applyLiveGains(next) {
  if (!capture?.context) return;
  const time = capture.context.currentTime;
  if (micGainNode) micGainNode.gain.setValueAtTime(Number(next.micGain) || 0, time);
  if (speakerGainNode) speakerGainNode.gain.setValueAtTime(Number(next.speakerGain) || 0, time);
}

function openSettings() {
  if (settings) fillSettings(settings);
  settingsStatus.textContent = "";
  settingsPanel.hidden = false;
}

function closeSettings() {
  settingsPanel.hidden = true;
}

function releaseTracks(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) track.stop();
}

function releaseMedia(local) {
  if (!local) return;
  for (const stream of local.streams || []) releaseTracks(stream);
  local.streams = [];
  if (local.context && local.context.state !== "closed") local.context.close().catch(() => {});
  if (capture === local) {
    capture = null;
    micGainNode = null;
    speakerGainNode = null;
    setMeter("mic", 0);
    setMeter("speaker", 0);
    stopMeters();
  }
}

async function captureSystem(sourceId) {
  const attempts = [
    () => navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId } },
      video: {
        mandatory: {
          chromeMediaSource: "desktop",
          chromeMediaSourceId: sourceId,
          maxWidth: 16,
          maxHeight: 16,
          maxFrameRate: 1,
        },
      },
    }),
    () => navigator.mediaDevices.getDisplayMedia({
      audio: true,
      video: { width: 16, height: 16, frameRate: 1 },
    }),
  ];
  let lastError = null;
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("Speaker capture failed.");
}

function wire(context, stream, gainValue, limiter, kind) {
  const source = context.createMediaStreamSource(stream);
  const gain = context.createGain();
  gain.gain.value = Number(gainValue) || 0;
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  source.connect(gain);
  gain.connect(analyser);
  analyser.connect(limiter);
  if (kind === "mic") micGainNode = gain;
  else speakerGainNode = gain;
  return analyser;
}

function startMeters(local) {
  stopMeters();
  const buffers = {
    mic: new Uint8Array(512),
    speaker: new Uint8Array(512),
  };
  meterTimer = setInterval(() => {
    for (const kind of ["mic", "speaker"]) {
      const analyser = local.analysers[kind];
      if (!analyser) {
        setMeter(kind, 0);
        continue;
      }
      analyser.getByteTimeDomainData(buffers[kind]);
      let sum = 0;
      for (let index = 0; index < buffers[kind].length; index += 1) {
        const sample = (buffers[kind][index] - 128) / 128;
        sum += sample * sample;
      }
      setMeter(kind, Math.sqrt(sum / buffers[kind].length) * 3.2);
    }
  }, 100);
}

function stopMeters() {
  if (meterTimer) clearInterval(meterTimer);
  meterTimer = null;
}

async function stoppedBeforeStart(local) {
  releaseMedia(local);
  await window.recorder.cancel();
}

async function startCapture() {
  if (capture) return;
  const local = {
    streams: [],
    context: null,
    recorder: null,
    analysers: {},
    writeChain: Promise.resolve(),
    writeError: null,
    abandon: false,
    abandonMessage: "",
    startedAt: 0,
  };
  try {
    const currentSettings = await window.recorder.getSettings();
    if (cancelRequested) return stoppedBeforeStart(local);

    let sourceId = null;
    try {
      const source = await window.recorder.getCaptureSource();
      sourceId = source?.id || null;
    } catch {
      sourceId = null;
    }
    if (cancelRequested) return stoppedBeforeStart(local);

    let systemStream = null;
    let systemError = sourceId ? "" : "No screen was available for speaker capture.";
    if (sourceId) {
      try {
        systemStream = await captureSystem(sourceId);
        if (!systemStream.getAudioTracks().length) {
          systemError = "Speaker capture returned no audio track.";
          releaseTracks(systemStream);
          systemStream = null;
        }
      } catch (error) {
        systemError = error.message || String(error);
        systemStream = null;
      }
    }

    let micStream = null;
    let micError = "";
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        video: false,
      });
    } catch (error) {
      micError = error.message || String(error);
    }
    if (cancelRequested) {
      releaseTracks(systemStream);
      releaseTracks(micStream);
      return stoppedBeforeStart(local);
    }
    if (!systemStream && !micStream) {
      throw new Error(`Could not record. Microphone: ${micError || "unavailable"}. Speakers: ${systemError || "unavailable"}.`);
    }

    const context = new AudioContext();
    local.context = context;
    if (context.state === "suspended") await context.resume();
    if (context.state !== "running") {
      throw new Error("Audio could not start. Click Record in the window and try again.");
    }
    const destination = context.createMediaStreamDestination();
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 3;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;
    limiter.connect(destination);

    if (micStream) local.streams.push(micStream);
    if (systemStream) local.streams.push(systemStream);
    if (micStream) local.analysers.mic = wire(context, micStream, currentSettings.micGain, limiter, "mic");
    if (systemStream) {
      // Keep the tiny video track alive. Stopping it can end the speaker loopback.
      const audioOnly = new MediaStream(systemStream.getAudioTracks());
      local.analysers.speaker = wire(context, audioOnly, currentSettings.speakerGain, limiter, "speaker");
    }

    const mimeType = ["audio/webm;codecs=opus", "audio/webm"].find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error("This system cannot record WebM audio.");
    if (cancelRequested) return stoppedBeforeStart(local);

    await window.recorder.begin({ sources: { mic: Boolean(micStream), speakers: Boolean(systemStream) } });
    const recorder = new MediaRecorder(destination.stream, { mimeType, audioBitsPerSecond: 128000 });
    local.recorder = recorder;
    local.startedAt = Date.now();
    recorder.addEventListener("dataavailable", (event) => {
      local.writeChain = local.writeChain
        .then(async () => {
          if (!event.data || !event.data.size) return;
          const bytes = new Uint8Array(await event.data.arrayBuffer());
          await window.recorder.writeChunk(bytes);
        })
        .catch((error) => {
          local.writeError = error;
        });
    });
    recorder.addEventListener("stop", () => {
      const durationMs = Date.now() - local.startedAt;
      local.writeChain
        .then(async () => {
          releaseMedia(local);
          stopMeters();
          if (local.abandon) {
            await window.recorder.fail(local.abandonMessage || "Recording stopped.");
            return;
          }
          if (local.writeError) {
            await window.recorder.fail(local.writeError.message || "Could not write audio.");
            return;
          }
          await window.recorder.end({ durationMs });
        })
        .catch(async (error) => {
          releaseMedia(local);
          stopMeters();
          await window.recorder.fail(error.message || "Could not save the recording.");
        });
    });

    const warnings = [];
    if (!micStream) warnings.push(`Microphone off: ${micError}`);
    if (!systemStream) warnings.push(`Speakers off: ${systemError}`);
    if (cancelRequested) {
      releaseMedia(local);
      await window.recorder.cancel();
      return;
    }
    capture = local;
    startMeters(local);
    await window.recorder.ready(warnings.join(" "));
    if (cancelRequested) {
      releaseMedia(local);
      await window.recorder.cancel();
      return;
    }
    recorder.start(1000);
  } catch (error) {
    releaseMedia(local);
    stopMeters();
    await window.recorder.fail(error.message || "Could not start recording.");
  }
}

window.recorder.onCommand(async ({ action }) => {
  if (action === "start") {
    cancelRequested = false;
    await startCapture();
    return;
  }
  cancelRequested = true;
  if (capture?.recorder && capture.recorder.state === "recording") capture.recorder.stop();
});

window.recorder.onState((state) => {
  phase = state.phase;
  startedAt = state.startedAt;
  if (state.message) setStatus(state.message);
  else if (phase === "idle") setStatus("");
  if (state.shortcut && settings) {
    settings.shortcut = state.shortcut;
    shortcutHint.textContent = `Toggle with ${shortcutLabel(settings.shortcut)}, from the tray, or with this button. Closing the window leaves the app running.`;
  }
  paintToggle();
  paintTimer();
});

window.recorder.onLibrary(() => {
  reloadLibrary().catch((error) => setStatus(errorMessage(error)));
});

window.recorder.onOpenSettings(() => openSettings());

recordButton.addEventListener("click", () => {
  window.recorder.toggle().catch((error) => setStatus(errorMessage(error)));
});

document.querySelector("#open-folder").addEventListener("click", () => {
  window.recorder.openSaveDir().catch((error) => setStatus(errorMessage(error)));
});
document.querySelector("#open-settings").addEventListener("click", () => openSettings());
document.querySelector("#close-settings").addEventListener("click", () => closeSettings());
document.querySelector("#browse-dir").addEventListener("click", async () => {
  try {
    const folder = await window.recorder.chooseSaveDir();
    if (folder) document.querySelector("#save-dir").value = folder;
  } catch (error) {
    settingsStatus.textContent = errorMessage(error);
  }
});
document.querySelector("#open-console").addEventListener("click", () => {
  window.recorder.openExternal("https://console.x.ai").catch((error) => {
    settingsStatus.textContent = errorMessage(error);
  });
});
document.querySelector("#mic-gain").addEventListener("input", paintGains);
document.querySelector("#speaker-gain").addEventListener("input", paintGains);
document.querySelector("#check-key").addEventListener("click", async () => {
  settingsStatus.textContent = "Checking the key…";
  try {
    const result = await window.recorder.checkKey(collectSettings());
    settingsStatus.textContent = result.message;
  } catch (error) {
    settingsStatus.textContent = errorMessage(error);
  }
});

settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  settingsStatus.textContent = "Saving…";
  try {
    const result = await window.recorder.setSettings(collectSettings());
    settings = result.settings;
    applyLiveGains(settings);
    settingsStatus.textContent = result.warning || "Saved.";
    await reloadLibrary();
  } catch (error) {
    settingsStatus.textContent = errorMessage(error);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !settingsPanel.hidden) {
    closeSettings();
    return;
  }
  if (event.code !== "Space") return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "A") return;
  event.preventDefault();
  window.recorder.toggle().catch((error) => setStatus(errorMessage(error)));
});

player.addEventListener("error", () => {
  if (player.src) setStatus("Could not play that recording.");
});

setInterval(paintTimer, 200);

async function init() {
  const version = await window.recorder.getVersion();
  document.querySelector("#app-version").textContent = `Record Everything ${version}`;
  const state = await window.recorder.getState();
  phase = state.phase;
  startedAt = state.startedAt;
  setStatus(state.message || "");
  paintToggle();
  await reloadLibrary();
}

init().catch((error) => setStatus(errorMessage(error)));
