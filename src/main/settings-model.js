const fs = require("fs");
const path = require("path");

const DEFAULTS = {
  saveDir: "",
  apiBaseUrl: "https://api.x.ai/v1",
  apiKey: "",
  sttModel: "grok-voice-transcribe-2.0",
  summaryModel: "grok-4.7",
  language: "",
  micGain: 1,
  speakerGain: 1,
  shortcut: "CommandOrControl+Alt+R",
  startMinimized: false,
  seenTrayHint: false,
};

function clampGain(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(2, Math.max(0, Math.round(number * 100) / 100));
}

function cleanModel(value, fallback, label) {
  const model = String(value || "").trim();
  if (!model) return fallback;
  if (!/^[\w.-]{1,80}$/.test(model)) {
    throw new Error(`${label} model id is not valid.`);
  }
  return model;
}

function normalizeSettings(current, input) {
  const next = { ...DEFAULTS, ...current };
  const source = input && typeof input === "object" ? input : {};

  if (Object.prototype.hasOwnProperty.call(source, "saveDir")) {
    const raw = String(source.saveDir || "").trim();
    if (!raw) throw new Error("Choose a folder for recordings.");
    const dir = path.resolve(raw);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.statSync(dir).isDirectory()) throw new Error("Save folder is not a directory.");
    next.saveDir = dir;
  }

  if (Object.prototype.hasOwnProperty.call(source, "apiBaseUrl")) {
    const raw = String(source.apiBaseUrl || "").trim().replace(/\/+$/, "");
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("API base URL is not valid.");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("API base URL must start with http:// or https://.");
    }
    next.apiBaseUrl = raw;
  }

  if (Object.prototype.hasOwnProperty.call(source, "apiKey")) {
    const apiKey = String(source.apiKey ?? "");
    if (apiKey.length > 500 || /[\r\n]/.test(apiKey)) throw new Error("API key is not valid.");
    next.apiKey = apiKey.trim();
  }

  if (Object.prototype.hasOwnProperty.call(source, "sttModel")) {
    next.sttModel = cleanModel(source.sttModel, DEFAULTS.sttModel, "Transcription");
  }
  if (Object.prototype.hasOwnProperty.call(source, "summaryModel")) {
    next.summaryModel = cleanModel(source.summaryModel, DEFAULTS.summaryModel, "Summary");
  }

  if (Object.prototype.hasOwnProperty.call(source, "language")) {
    const language = String(source.language || "").trim();
    if (language && !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(language)) {
      throw new Error("Language must look like en or pt-BR.");
    }
    next.language = language;
  }

  if (Object.prototype.hasOwnProperty.call(source, "micGain")) next.micGain = clampGain(source.micGain);
  if (Object.prototype.hasOwnProperty.call(source, "speakerGain")) next.speakerGain = clampGain(source.speakerGain);

  if (Object.prototype.hasOwnProperty.call(source, "shortcut")) {
    const shortcut = String(source.shortcut || "").trim();
    if (!/^[A-Za-z0-9+]+$/.test(shortcut) || shortcut.length > 80) {
      throw new Error("Shortcut must be an accelerator such as CommandOrControl+Alt+R.");
    }
    next.shortcut = shortcut;
  }

  if (Object.prototype.hasOwnProperty.call(source, "startMinimized")) {
    next.startMinimized = Boolean(source.startMinimized);
  }

  next.seenTrayHint = Boolean(current?.seenTrayHint);
  return next;
}

module.exports = { DEFAULTS, normalizeSettings };
