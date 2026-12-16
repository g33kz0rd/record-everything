const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  dialog,
  shell,
  session,
  desktopCapturer,
  globalShortcut,
  powerSaveBlocker,
  protocol,
  Notification,
  nativeImage,
  ipcMain,
} = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createAppUpdater } = require("./app-update");
const { pathToFileURL } = require("url");
const { formatDuration, shortcutLabel } = require("../shared/format");
const { fileNameFromRecordingUrl, resolveInside } = require("./safe-path");
const { buildFileResponse } = require("./media-response");
const { normalizeSettings } = require("./settings-model");
const { loadSettings, saveSettings } = require("./settings-store");
const { listRecordings, requireRecording, deleteRecording } = require("./library");
const { createSession, writeChunk, finishSession, abortSession } = require("./session");
const { checkKey } = require("./ai");
const {
  int16FromIpc,
  openMp3Session,
  writeMp3Samples,
  finishMp3Session,
  abortMp3Session,
} = require("./mp3-session");

const smoke = process.argv.includes("--record-everything-smoke");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "recfile",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
      bypassCSP: true,
    },
  },
]);

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");

if (smoke) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "record-everything-"));
  fs.mkdirSync(path.join(tempRoot, "user-data"), { recursive: true });
  fs.mkdirSync(path.join(tempRoot, "recordings"), { recursive: true });
  app.setPath("userData", path.join(tempRoot, "user-data"));
  process.env.RECORD_EVERYTHING_SAVE_DIR = path.join(tempRoot, "recordings");
}

if (process.platform === "win32") {
  app.setAppUserModelId("com.g33kz0rd.recordeverything");
}

let win = null;
let tray = null;
let settings;
let settingsPath;
let sessionFile = null;
let phase = "idle";
let startedAt = null;
let lastError = "";
let blockerId = null;
let rendererReady = false;
let pendingCommand = null;
let allowQuit = false;
let quitAfterStop = false;
let shortcutWarning = "";
const jobs = new Set();
const mp3Sessions = new Map();
let op = Promise.resolve();
let updater = null;

function spawnApply(scriptPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { detached: true, stdio: "ignore", windowsHide: true }
    );
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function broadcastUpdate() {
  if (!updater || !win || win.webContents.isDestroyed()) return;
  win.webContents.send("app:update", updater.snapshot());
}

function abortPreparedMp3() {
  for (const session of mp3Sessions.values()) abortMp3Session(session);
  for (const id of mp3Sessions.keys()) jobs.delete(id);
  mp3Sessions.clear();
}

function enqueue(task) {
  const run = op.then(task, task);
  op = run.then(
    () => {},
    () => {}
  );
  return run;
}

function asset(name) {
  if (app.isPackaged) return path.join(process.resourcesPath, "assets", name);
  return path.join(__dirname, "../../assets", name);
}

function defaultSaveDir() {
  if (process.env.RECORD_EVERYTHING_SAVE_DIR) return process.env.RECORD_EVERYTHING_SAVE_DIR;
  return path.join(app.getPath("documents"), "Record Everything");
}

function statePayload() {
  return {
    phase,
    startedAt,
    message: lastError || shortcutWarning || "",
    shortcut: settings.shortcut,
  };
}

function broadcast() {
  if (!win || win.webContents.isDestroyed()) return;
  win.webContents.send("recording:state", statePayload());
}

function notifyLibrary() {
  if (!win || win.webContents.isDestroyed()) return;
  win.webContents.send("library:changed");
}

function notify(title, body) {
  if (smoke || !Notification.isSupported()) return;
  const icon = asset("icon.png");
  const notification = new Notification({
    title,
    body,
    icon: fs.existsSync(icon) ? icon : undefined,
  });
  notification.show();
}

function startBlocker() {
  if (blockerId != null && powerSaveBlocker.isStarted(blockerId)) return;
  blockerId = powerSaveBlocker.start("prevent-app-suspension");
}

function stopBlocker() {
  if (blockerId != null && powerSaveBlocker.isStarted(blockerId)) {
    powerSaveBlocker.stop(blockerId);
  }
  blockerId = null;
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function sendCommand(action) {
  pendingCommand = action;
  if (!rendererReady || !win || win.webContents.isDestroyed()) return;
  const next = pendingCommand;
  pendingCommand = null;
  win.webContents.send("recording:command", { action: next });
}

function requestStop() {
  if (phase !== "recording" && phase !== "starting") return;
  phase = "stopping";
  broadcast();
  updateTray();
  sendCommand("stop");
}

function toggle() {
  if (phase === "stopping") return;
  if (phase === "recording" || phase === "starting") {
    requestStop();
    return;
  }
  phase = "starting";
  lastError = "";
  broadcast();
  updateTray();
  sendCommand("start");
}

function finishQuitIfNeeded() {
  if (!quitAfterStop) return;
  allowQuit = true;
  app.quit();
}

function resetIdle(message) {
  if (sessionFile) abortSession(sessionFile);
  sessionFile = null;
  phase = "idle";
  startedAt = null;
  lastError = message || "";
  stopBlocker();
  broadcast();
  updateTray();
  finishQuitIfNeeded();
}

function applyShortcut() {
  if (!app.isReady()) return shortcutWarning;
  try {
    globalShortcut.unregisterAll();
    const registered = globalShortcut.register(settings.shortcut, () => toggle());
    shortcutWarning = registered ? "" : `Could not register ${settings.shortcut}. Use the Record button instead.`;
  } catch (error) {
    shortcutWarning = error.message || "Could not register the shortcut.";
  }
  return shortcutWarning;
}

function trayImage(recording) {
  const file = asset(recording ? "tray-recording.png" : "tray-idle.png");
  const image = nativeImage.createFromPath(file);
  return image.isEmpty() ? nativeImage.createEmpty() : image;
}

function updateTray() {
  if (!tray) return;
  const active = phase === "recording" || phase === "starting" || phase === "stopping";
  tray.setImage(trayImage(phase === "recording"));
  if (phase === "recording" && startedAt) {
    tray.setToolTip(`Record Everything — Recording ${formatDuration(Date.now() - startedAt)}`);
  } else if (phase === "starting") {
    tray.setToolTip("Record Everything — Starting");
  } else if (phase === "stopping") {
    tray.setToolTip("Record Everything — Saving");
  } else {
    tray.setToolTip("Record Everything");
  }
  const label = active ? "Stop recording" : "Start recording";
  const update = updater ? updater.snapshot() : null;
  const updateItems = [];
  if (update && update.phase === "downloading") {
    updateItems.push({ label: "Downloading update…", enabled: false });
  } else if (update) {
    updateItems.push({
      label: update.phase === "error" ? "Retry update" : `Update to ${update.version}`,
      click: () => {
        updater.install().catch((error) => console.error(error));
      },
    });
  }
  const menu = Menu.buildFromTemplate([
    {
      label: `${label} (${shortcutLabel(settings.shortcut)})`,
      enabled: phase !== "stopping",
      click: () => toggle(),
    },
    { type: "separator" },
    { label: "Show recordings", click: () => showWindow() },
    {
      label: "Settings",
      click: () => {
        showWindow();
        if (win && !win.webContents.isDestroyed()) win.webContents.send("settings:open");
      },
    },
    {
      label: "Open save folder",
      click: () => shell.openPath(settings.saveDir),
    },
    { type: "separator" },
    ...updateItems,
    ...(updateItems.length ? [{ type: "separator" }] : []),
    { label: "Quit", click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  try {
    tray = new Tray(trayImage(false));
  } catch (error) {
    console.error("Tray unavailable:", error.message);
    tray = null;
    return;
  }
  tray.on("click", () => showWindow());
  tray.on("double-click", () => showWindow());
  updateTray();
}

function installHandlers() {
  const allowed = new Set([
    "media",
    "microphone",
    "audioCapture",
    "display-capture",
    "mediaKeySystem",
    "clipboard-sanitized-write",
  ]);
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => allowed.has(permission));

  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    let answered = false;
    const reply = (value) => {
      if (answered) return;
      answered = true;
      try {
        callback(value);
      } catch {
        // The page cancelled the capture request.
      }
    };
    desktopCapturer
      .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false })
      .then((sources) => {
        if (!sources.length) reply({});
        else reply({ video: sources[0], audio: "loopback" });
      })
      .catch(() => reply({}));
  }, { useSystemPicker: false });

  protocol.handle("recfile", (request) => {
    try {
      const filename = fileNameFromRecordingUrl(request.url);
      if (!filename) return new Response("Bad request", { status: 400 });
      const full = resolveInside(settings.saveDir, filename);
      if (!full) return new Response("Forbidden", { status: 403 });
      if (!fs.existsSync(full)) return new Response("Not found", { status: 404 });
      return buildFileResponse(full, request);
    } catch (error) {
      return new Response(error.message || "Could not read the recording.", { status: 500 });
    }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 780,
    minWidth: 840,
    minHeight: 640,
    show: false,
    backgroundColor: "#14120f",
    title: "Record Everything",
    autoHideMenuBar: true,
    icon: asset("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    let allowed = false;
    try {
      const target = new URL(url);
      const expected = pathToFileURL(path.join(__dirname, "../renderer/index.html"));
      allowed =
        target.protocol === "file:" &&
        decodeURIComponent(target.pathname) === decodeURIComponent(expected.pathname);
    } catch {
      allowed = false;
    }
    if (!allowed) event.preventDefault();
  });
  win.webContents.on("did-finish-load", () => {
    rendererReady = true;
    broadcast();
    broadcastUpdate();
    if (pendingCommand) sendCommand(pendingCommand);
    if (smoke) {
      runSmoke().catch((error) => {
        console.error("SMOKE_FAIL", error);
        app.exit(1);
      });
    }
  });
  win.webContents.on("render-process-gone", () => {
    abortPreparedMp3();
    resetIdle("The recording window stopped.");
  });
  win.on("minimize", (event) => {
    if (!tray || smoke) return;
    event.preventDefault();
    win.hide();
  });
  win.on("close", (event) => {
    if (allowQuit || smoke || !tray) return;
    event.preventDefault();
    win.hide();
  });
  win.on("hide", () => {
    if (tray) win.setSkipTaskbar(true);
  });
  win.on("show", () => {
    win.setSkipTaskbar(false);
    notifyLibrary();
  });
  win.loadFile(path.join(__dirname, "../renderer/index.html"));
}

async function runSmoke() {
  const name = "smoke-tone.webm";
  fs.writeFileSync(path.join(settings.saveDir, name), Buffer.from("not-a-real-webm-but-enough-bytes"));
  const payload = await win.webContents.executeJavaScript(`
    (async () => {
      const settings = await window.recorder.getSettings();
      const list = await window.recorder.listRecordings();
      const good = await fetch(${JSON.stringify(`recfile://track/?name=${encodeURIComponent(name)}`)});
      const goodBytes = good.ok ? (await good.arrayBuffer()).byteLength : 0;
      const bad = await fetch("recfile://track/?name=" + encodeURIComponent("../secret.txt"));
      let decoded = 0;
      let mp3Name = "";
      let mp3Error = "";
      try {
        const rate = 16000;
        const count = 3200;
        const dataBytes = count * 2;
        const wav = new ArrayBuffer(44 + dataBytes);
        const view = new DataView(wav);
        const writeStr = (offset, text) => {
          for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
        };
        writeStr(0, "RIFF");
        view.setUint32(4, 36 + dataBytes, true);
        writeStr(8, "WAVE");
        writeStr(12, "fmt ");
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, rate, true);
        view.setUint32(28, rate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeStr(36, "data");
        view.setUint32(40, dataBytes, true);
        for (let index = 0; index < count; index += 1) {
          const sample = Math.round(Math.sin((2 * Math.PI * 440 * index) / rate) * 12000);
          view.setInt16(44 + index * 2, sample, true);
        }
        const resampler = window.speechPcm.createSpeechResampler();
        const parts = [];
        await window.forEachDecodedBuffer(new Blob([wav], { type: "audio/wav" }), async (buffer) => {
          decoded += buffer.length;
          const pcm = resampler.push(buffer);
          if (pcm.length) parts.push(pcm);
        });
        const tail = resampler.flush();
        if (tail.length) parts.push(tail);
        await window.recorder.mp3Begin("smoke-tone");
        for (const part of parts) {
          const bytes = new Uint8Array(part.byteLength);
          bytes.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
          await window.recorder.mp3Chunk("smoke-tone", bytes);
        }
        const done = await window.recorder.mp3End("smoke-tone");
        mp3Name = done.filename || "";
      } catch (error) {
        mp3Error = error && error.message ? error.message : String(error);
        try { await window.recorder.mp3Abort("smoke-tone"); } catch (abortError) {}
      }
      return {
        title: document.querySelector("h1")?.textContent || "",
        hasToggle: Boolean(document.querySelector("#record-toggle")),
        hasList: Boolean(document.querySelector("#recordings")),
        hasSettings: Boolean(document.querySelector("#settings-form")),
        hasDecoder: typeof window.forEachDecodedBuffer === "function",
        hasSpeech: typeof window.speechPcm?.createSpeechResampler === "function",
        hasTranscribe: [...document.querySelectorAll("button")].some((button) => /^(Transcribe|Summarize)/.test(button.textContent || "")),
        recordingsOverflow: getComputedStyle(document.querySelector("#recordings")).overflowY,
        playerPosition: getComputedStyle(document.querySelector("#player-bar")).position,
        saveDir: settings.saveDir,
        listed: list.some((item) => item.filename === ${JSON.stringify(name)}),
        goodStatus: good.status,
        goodBytes,
        badStatus: bad.status,
        phase: document.querySelector("#phase-label")?.textContent || "",
        decoded,
        mp3Name,
        mp3Error,
      };
    })()
  `);
  const problems = [];
  if (payload.title !== "Record Everything") problems.push(`title:${payload.title}`);
  if (!payload.hasToggle || !payload.hasList || !payload.hasSettings) problems.push("dom");
  if (!payload.hasDecoder || !payload.hasSpeech) problems.push("decoder");
  if (payload.hasTranscribe) problems.push("buttons");
  if (payload.recordingsOverflow !== "auto" && payload.recordingsOverflow !== "scroll") {
    problems.push(`scroll:${payload.recordingsOverflow}`);
  }
  if (payload.playerPosition === "fixed") problems.push("player");
  if (!payload.listed) problems.push("list");
  if (payload.goodStatus !== 200 || payload.goodBytes < 10) {
    problems.push(`protocol:${payload.goodStatus}:${payload.goodBytes}`);
  }
  if (payload.badStatus !== 400 && payload.badStatus !== 403) problems.push(`traversal:${payload.badStatus}`);
  if (!payload.saveDir) problems.push("saveDir");
  if (payload.mp3Error || payload.decoded < 1000 || payload.mp3Name !== "smoke-tone.mp3") {
    problems.push(`mp3:${payload.mp3Error || payload.decoded}:${payload.mp3Name}`);
  } else {
    const mp3Path = path.join(settings.saveDir, payload.mp3Name);
    const head = fs.existsSync(mp3Path) ? fs.readFileSync(mp3Path) : Buffer.alloc(0);
    if (head.length < 200 || head[0] !== 0xff) problems.push(`mp3file:${head.length}`);
  }
  if (problems.length) {
    console.error("SMOKE_FAIL", problems.join(", "), JSON.stringify(payload));
    app.exit(1);
    return;
  }
  console.log("SMOKE_OK");
  allowQuit = true;
  app.exit(0);
}

function assertNotCurrentRecording(id) {
  if (sessionFile && sessionFile.id === id) {
    throw new Error("Stop the recording before changing that file.");
  }
}

function recordingPaths(item) {
  const audioPath = resolveInside(settings.saveDir, item.filename);
  const mp3Path = resolveInside(settings.saveDir, `${item.id}.mp3`);
  const partPath = resolveInside(settings.saveDir, `${item.id}.mp3.part`);
  if (!audioPath || !mp3Path || !partPath) throw new Error("Could not store an MP3 for that recording.");
  return { audioPath, mp3Path, partPath, mp3Name: `${item.id}.mp3` };
}

function mp3Fresh(item) {
  const { audioPath, mp3Path, mp3Name } = recordingPaths(item);
  if (!fs.existsSync(audioPath) || !fs.existsSync(mp3Path)) return "";
  const audioStat = fs.statSync(audioPath);
  const mp3Stat = fs.statSync(mp3Path);
  if (mp3Stat.size < 256 || mp3Stat.mtimeMs + 500 < audioStat.mtimeMs) return "";
  return mp3Name;
}

async function withJob(id, task) {
  const item = requireRecording(settings.saveDir, id);
  if (jobs.has(item.id)) throw new Error("This recording is already being prepared.");
  jobs.add(item.id);
  try {
    return await task(item);
  } finally {
    jobs.delete(item.id);
  }
}

function registerIpc() {
  ipcMain.handle("app:version", () => app.getVersion());
  ipcMain.handle("app:update", () => (updater ? updater.snapshot() : null));
  ipcMain.handle("app:update-install", () => (updater ? updater.install() : null));
  ipcMain.handle("app:update-dismiss", () => (updater ? updater.dismiss() : null));
  ipcMain.handle("recording:state", () => statePayload());
  ipcMain.handle("recording:toggle", () => {
    toggle();
    return statePayload();
  });
  ipcMain.handle("capture:source", async () => {
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    });
    if (!sources.length) return { id: null, name: "" };
    return { id: sources[0].id, name: sources[0].name };
  });
  ipcMain.handle("recording:begin", (_event, info) =>
    enqueue(async () => {
      if (sessionFile) throw new Error("Already recording.");
      sessionFile = createSession(settings.saveDir, info?.sources);
      return { id: sessionFile.id };
    })
  );
  ipcMain.handle("recording:chunk", (_event, bytes) =>
    enqueue(async () => {
      if (!sessionFile) throw new Error("Recording is not active.");
      await writeChunk(sessionFile, bytes);
      return true;
    })
  );
  ipcMain.handle("recording:ready", (_event, warning) =>
    enqueue(async () => {
      if (phase !== "starting" && phase !== "recording") return { ok: false };
      phase = "recording";
      startedAt = startedAt || Date.now();
      lastError = typeof warning === "string" ? warning : "";
      startBlocker();
      broadcast();
      updateTray();
      if (win && !win.isVisible()) {
        notify("Recording started", lastError || "Microphone and speakers are being recorded.");
      }
      return { ok: true };
    })
  );
  ipcMain.handle("recording:end", (_event, info) =>
    enqueue(async () => {
      try {
        let meta = null;
        if (sessionFile) {
          meta = await finishSession(sessionFile, info || {});
          sessionFile = null;
        }
        phase = "idle";
        startedAt = null;
        lastError = "";
        stopBlocker();
        broadcast();
        updateTray();
        notifyLibrary();
        if (meta && win && !win.isVisible()) notify("Recording saved", meta.filename);
        finishQuitIfNeeded();
        return meta;
      } catch (error) {
        resetIdle(error.message || "Could not save the recording.");
        throw error;
      }
    })
  );
  ipcMain.handle("recording:fail", (_event, message) =>
    enqueue(async () => {
      resetIdle(String(message || "Recording failed."));
      if (win && !win.isDestroyed() && !win.isVisible() && !smoke) showWindow();
      return { ok: false, message: lastError };
    })
  );
  ipcMain.handle("recording:cancel", () =>
    enqueue(async () => {
      resetIdle("");
      return { ok: true };
    })
  );
  ipcMain.handle("recordings:list", () => listRecordings(settings.saveDir));
  ipcMain.handle("recordings:delete", async (_event, id) => {
    const item = requireRecording(settings.saveDir, id);
    assertNotCurrentRecording(item.id);
    const parent = win && !win.isDestroyed() && win.isVisible() ? win : undefined;
    const result = await dialog.showMessageBox(parent, {
      type: "warning",
      buttons: ["Delete", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "Delete recording",
      message: `Delete ${item.filename}?`,
      detail: "This removes the WebM, the MP3, and any saved transcript or summary.",
    });
    if (result.response !== 0) return { deleted: false };
    if (jobs.has(item.id)) throw new Error("Wait until the MP3 is finished before deleting this recording.");
    deleteRecording(settings.saveDir, item.id);
    notifyLibrary();
    return { deleted: true, id: item.id };
  });
  ipcMain.handle("recordings:show", (_event, id) => {
    const item = requireRecording(settings.saveDir, id);
    const mp3 = mp3Fresh(item);
    const target = mp3 ? recordingPaths(item).mp3Path : resolveInside(settings.saveDir, item.filename);
    if (!target) throw new Error("That recording is no longer in the folder.");
    shell.showItemInFolder(target);
    return true;
  });
  ipcMain.handle("recordings:mp3-begin", async (_event, id) => {
    const item = requireRecording(settings.saveDir, id);
    assertNotCurrentRecording(item.id);
    const existing = mp3Fresh(item);
    if (existing) return { fresh: true, filename: existing };
    if (jobs.has(item.id) || mp3Sessions.has(item.id)) {
      throw new Error("This recording is already being prepared.");
    }
    const { partPath, mp3Name } = recordingPaths(item);
    jobs.add(item.id);
    try {
      mp3Sessions.set(item.id, openMp3Session(partPath));
      return { fresh: false, filename: mp3Name };
    } catch (error) {
      jobs.delete(item.id);
      mp3Sessions.delete(item.id);
      throw error;
    }
  });
  ipcMain.handle("recordings:mp3-chunk", async (_event, id, bytes) => {
    const session = mp3Sessions.get(id);
    if (!session) throw new Error("The MP3 conversion is not running.");
    await writeMp3Samples(session, int16FromIpc(bytes));
    return true;
  });
  ipcMain.handle("recordings:mp3-end", async (_event, id) => {
    const item = requireRecording(settings.saveDir, id);
    const session = mp3Sessions.get(item.id);
    if (!session) throw new Error("The MP3 conversion is not running.");
    mp3Sessions.delete(item.id);
    try {
      const { mp3Path, mp3Name } = recordingPaths(item);
      await finishMp3Session(session, mp3Path);
      return { filename: mp3Name };
    } catch (error) {
      abortMp3Session(session);
      throw error;
    } finally {
      jobs.delete(item.id);
    }
  });
  ipcMain.handle("recordings:mp3-abort", async (_event, id) => {
    const session = mp3Sessions.get(id);
    if (session) {
      mp3Sessions.delete(id);
      abortMp3Session(session);
    }
    jobs.delete(id);
    return true;
  });
  ipcMain.handle("settings:get", () => ({ ...settings }));
  ipcMain.handle("settings:set", (_event, input) => {
    const requested = input?.saveDir ? path.resolve(String(input.saveDir)) : path.resolve(settings.saveDir);
    if (phase !== "idle" && requested !== path.resolve(settings.saveDir)) {
      throw new Error("Stop the recording before changing the save folder.");
    }
    settings = saveSettings(settingsPath, normalizeSettings(settings, input || {}));
    const warning = applyShortcut();
    updateTray();
    broadcast();
    notifyLibrary();
    return { settings: { ...settings }, warning };
  });
  ipcMain.handle("settings:choose-dir", async () => {
    const parent = win && !win.isDestroyed() ? win : undefined;
    const result = await dialog.showOpenDialog(parent, {
      title: "Choose a recordings folder",
      defaultPath: settings.saveDir,
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });
  ipcMain.handle("settings:open-dir", async () => {
    const error = await shell.openPath(settings.saveDir);
    if (error) throw new Error(error);
    return true;
  });
  ipcMain.handle("settings:check", async (_event, input) => {
    const draft = normalizeSettings(settings, input || {});
    const text = await checkKey(draft);
    return { ok: true, message: `Key accepted. Service replied: ${text.slice(0, 80)}` };
  });
  ipcMain.handle("app:open-external", async (_event, url) => {
    const parsed = new URL(String(url));
    if (parsed.protocol !== "https:") throw new Error("Only https links can be opened.");
    if (parsed.hostname !== "console.x.ai" && parsed.hostname !== "docs.x.ai") {
      throw new Error("That link is not allowed.");
    }
    await shell.openExternal(parsed.href);
    return true;
  });
}

async function start() {
  settingsPath = path.join(app.getPath("userData"), "settings.json");
  settings = loadSettings(settingsPath, defaultSaveDir());
  updater = createAppUpdater({
    platform: process.platform,
    packaged: app.isPackaged,
    smoke,
    version: () => app.getVersion(),
    portableFile: () => process.env.PORTABLE_EXECUTABLE_FILE || "",
    userData: () => app.getPath("userData"),
    pid: process.pid,
    tempDir: () => os.tmpdir(),
    phase: () => phase,
    show: () => showWindow(),
    quit: () => {
      allowQuit = true;
      app.quit();
    },
    spawnApply,
    log: (error) => console.error("update check failed:", error?.message || error),
    onChange: (event) => {
      broadcastUpdate();
      updateTray();
      if (event === "offer" && win && !win.isDestroyed() && !win.isVisible()) {
        const snap = updater.snapshot();
        if (snap) notify("Update available", `Version ${snap.version} is ready.`);
      }
    },
  });
  installHandlers();
  registerIpc();
  createWindow();
  if (!smoke) createTray();
  updater.check().catch((error) => console.error("update check failed:", error?.message || error));
  shortcutWarning = applyShortcut();
  setInterval(() => {
    if (phase === "recording") updateTray();
  }, 1000).unref();
  if (!smoke && tray && !settings.seenTrayHint) {
    notify(
      "Record Everything is in the tray",
      "Closing the window keeps the app running. Quit from the tray icon when you want it to exit."
    );
    settings.seenTrayHint = true;
    saveSettings(settingsPath, settings);
  }
  win.once("ready-to-show", () => {
    if (!settings.startMinimized || smoke) showWindow();
  });
}

app.on("before-quit", (event) => {
  if (allowQuit || smoke) return;
  if (phase === "idle") {
    allowQuit = true;
    return;
  }
  event.preventDefault();
  if (!quitAfterStop) {
    quitAfterStop = true;
    requestStop();
    setTimeout(() => {
      allowQuit = true;
      app.exit(0);
    }, 8000).unref();
  }
});

app.on("will-quit", () => {
  if (app.isReady()) {
    try {
      globalShortcut.unregisterAll();
    } catch {
      // A second launch quits before the app is ready.
    }
  }
  stopBlocker();
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  if (smoke) {
    setTimeout(() => {
      console.error("SMOKE_FAIL timeout");
      app.exit(1);
    }, 25000).unref();
  }
  app.whenReady().then(start).catch((error) => {
    console.error(error);
    app.exit(1);
  });
}
