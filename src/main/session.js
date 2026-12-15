const fs = require("fs");
const path = require("path");
const { finished } = require("stream/promises");

function stamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function uniqueRecordingBase(dir, base) {
  let name = base;
  let number = 2;
  while (
    fs.existsSync(path.join(dir, `${name}.webm`)) ||
    fs.existsSync(path.join(dir, `${name}.json`)) ||
    fs.existsSync(path.join(dir, `${name}.mp3`)) ||
    fs.existsSync(path.join(dir, `${name}.mp3.part`))
  ) {
    name = `${base}-${number}`;
    number += 1;
  }
  return name;
}

function createSession(dir, sources) {
  fs.mkdirSync(dir, { recursive: true });
  const createdAt = new Date();
  const id = uniqueRecordingBase(dir, `Recording ${stamp(createdAt)}`);
  const audioPath = path.join(dir, `${id}.webm`);
  const metaPath = path.join(dir, `${id}.json`);
  const stream = fs.createWriteStream(audioPath);
  stream.on("error", () => {
    // writeChunk rejects through its callback. This keeps the process alive.
  });
  return {
    id,
    audioPath,
    metaPath,
    stream,
    createdAt: createdAt.toISOString(),
    sources: {
      mic: Boolean(sources?.mic),
      speakers: Boolean(sources?.speakers),
    },
  };
}

function toBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes);
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  if (Array.isArray(bytes)) return Buffer.from(bytes);
  if (bytes && bytes.type === "Buffer" && Array.isArray(bytes.data)) return Buffer.from(bytes.data);
  throw new Error("Bad audio chunk.");
}

function writeChunk(session, bytes) {
  const buffer = toBuffer(bytes);
  return new Promise((resolve, reject) => {
    session.stream.write(buffer, (error) => (error ? reject(error) : resolve()));
  });
}

function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

async function finishSession(session, info) {
  if (!session.stream.writableEnded && !session.stream.destroyed) {
    session.stream.end();
  }
  if (!session.stream.destroyed) await finished(session.stream);
  const bytes = fs.existsSync(session.audioPath) ? fs.statSync(session.audioPath).size : 0;
  if (bytes < 64) {
    if (fs.existsSync(session.audioPath)) fs.unlinkSync(session.audioPath);
    throw new Error("The recording file was empty.");
  }
  const meta = {
    id: session.id,
    filename: `${session.id}.webm`,
    createdAt: session.createdAt,
    durationMs: Math.max(0, Math.round(Number(info?.durationMs) || 0)),
    bytes,
    sources: session.sources,
    transcript: "",
    summary: "",
    transcriptModel: "",
    summaryModel: "",
    transcribedAt: "",
    summarizedAt: "",
  };
  writeJson(session.metaPath, meta);
  return meta;
}

function abortSession(session) {
  if (!session) return;
  if (!session.stream.destroyed) session.stream.destroy();
  for (const file of [session.audioPath, session.metaPath]) {
    if (fs.existsSync(file)) {
      try {
        fs.unlinkSync(file);
      } catch {
        // The next launch will still list a leftover file if the disk is locked.
      }
    }
  }
}

module.exports = {
  stamp,
  uniqueRecordingBase,
  createSession,
  writeChunk,
  finishSession,
  abortSession,
  writeJson,
};
