const fs = require("fs");
const path = require("path");
const { safeFileName, resolveInside } = require("./safe-path");
const { writeJson } = require("./session");

function readMeta(metaPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function publicItem(dir, filename) {
  const id = filename.slice(0, -".webm".length);
  const audioPath = path.join(dir, filename);
  const stat = fs.statSync(audioPath);
  const meta = readMeta(path.join(dir, `${id}.json`));
  return {
    id,
    filename,
    createdAt: typeof meta.createdAt === "string" ? meta.createdAt : stat.mtime.toISOString(),
    durationMs: Math.max(0, Number(meta.durationMs) || 0),
    bytes: stat.size,
    sources: meta.sources || null,
    transcript: typeof meta.transcript === "string" ? meta.transcript : "",
    summary: typeof meta.summary === "string" ? meta.summary : "",
    transcriptModel: typeof meta.transcriptModel === "string" ? meta.transcriptModel : "",
    summaryModel: typeof meta.summaryModel === "string" ? meta.summaryModel : "",
    transcribedAt: typeof meta.transcribedAt === "string" ? meta.transcribedAt : "",
    summarizedAt: typeof meta.summarizedAt === "string" ? meta.summarizedAt : "",
    mp3Ready: mp3Ready(dir, id),
  };
}

function mp3Ready(dir, id) {
  const mp3Path = resolveInside(dir, `${id}.mp3`);
  if (!mp3Path || !fs.existsSync(mp3Path)) return false;
  try {
    return fs.statSync(mp3Path).size > 256;
  } catch {
    return false;
  }
}

function listRecordings(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".webm") && safeFileName(name))
    .map((filename) => publicItem(dir, filename))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function requireRecording(dir, id) {
  const safeId = safeFileName(typeof id === "string" ? `${id}.webm` : "");
  if (!safeId) throw new Error("Unknown recording.");
  const audioPath = resolveInside(dir, safeId);
  if (!audioPath || !fs.existsSync(audioPath)) throw new Error("That recording is no longer in the folder.");
  return publicItem(dir, safeId);
}

function updateRecording(dir, id, patch) {
  const current = requireRecording(dir, id);
  const metaPath = resolveInside(dir, `${current.id}.json`);
  const next = {
    ...current,
    ...patch,
    id: current.id,
    filename: current.filename,
    bytes: current.bytes,
  };
  writeJson(metaPath, next);
  return requireRecording(dir, id);
}

function deleteRecording(dir, id) {
  const current = requireRecording(dir, id);
  const names = [current.filename, `${current.id}.json`, `${current.id}.mp3`, `${current.id}.mp3.part`];
  for (const name of names) {
    const full = resolveInside(dir, name);
    if (full && fs.existsSync(full)) fs.unlinkSync(full);
  }
  return current;
}

module.exports = { listRecordings, requireRecording, updateRecording, deleteRecording };
