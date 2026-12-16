const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("recorder", {
  getState: () => ipcRenderer.invoke("recording:state"),
  toggle: () => ipcRenderer.invoke("recording:toggle"),
  getCaptureSource: () => ipcRenderer.invoke("capture:source"),
  begin: (info) => ipcRenderer.invoke("recording:begin", info),
  writeChunk: (bytes) => ipcRenderer.invoke("recording:chunk", bytes),
  ready: (warning) => ipcRenderer.invoke("recording:ready", warning || ""),
  end: (info) => ipcRenderer.invoke("recording:end", info),
  fail: (message) => ipcRenderer.invoke("recording:fail", message),
  cancel: () => ipcRenderer.invoke("recording:cancel"),
  listRecordings: () => ipcRenderer.invoke("recordings:list"),
  deleteRecording: (id) => ipcRenderer.invoke("recordings:delete", id),
  showRecording: (id) => ipcRenderer.invoke("recordings:show", id),
  mp3Begin: (id) => ipcRenderer.invoke("recordings:mp3-begin", id),
  mp3Chunk: (id, bytes) => ipcRenderer.invoke("recordings:mp3-chunk", id, bytes),
  mp3End: (id) => ipcRenderer.invoke("recordings:mp3-end", id),
  mp3Abort: (id) => ipcRenderer.invoke("recordings:mp3-abort", id),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (settings) => ipcRenderer.invoke("settings:set", settings),
  chooseSaveDir: () => ipcRenderer.invoke("settings:choose-dir"),
  openSaveDir: () => ipcRenderer.invoke("settings:open-dir"),
  checkKey: (settings) => ipcRenderer.invoke("settings:check", settings),
  openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
  getVersion: () => ipcRenderer.invoke("app:version"),
  getUpdate: () => ipcRenderer.invoke("app:update"),
  installUpdate: () => ipcRenderer.invoke("app:update-install"),
  dismissUpdate: () => ipcRenderer.invoke("app:update-dismiss"),
  onUpdate: (callback) => subscribe("app:update", callback),
  onCommand: (callback) => subscribe("recording:command", callback),
  onState: (callback) => subscribe("recording:state", callback),
  onLibrary: (callback) => subscribe("library:changed", callback),
  onOpenSettings: (callback) => subscribe("settings:open", callback),
});
