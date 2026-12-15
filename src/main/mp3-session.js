const fs = require("fs");
const path = require("path");
const { finished } = require("stream/promises");
const { SPEECH_RATE, MIN_SPEECH_SAMPLES } = require("../renderer/speech-pcm");

const SPEECH_KBPS = 64;
let Encoder = null;

function loadEncoderClass() {
  if (Encoder) return Encoder;
  const file = path.join(__dirname, "../../node_modules/@breezystack/lamejs/dist/lamejs.iife.js");
  if (!fs.existsSync(file)) throw new Error("MP3 encoder is missing.");
  const code = fs.readFileSync(file, "utf8");
  const lamejs = Function(`${code}\nreturn lamejs;`)();
  if (typeof lamejs?.Mp3Encoder !== "function") throw new Error("MP3 encoder failed to load.");
  Encoder = lamejs.Mp3Encoder;
  return Encoder;
}

function bytesOf(data) {
  if (!data || !data.length) return Buffer.alloc(0);
  if (Buffer.isBuffer(data)) return data;
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.from(data);
}

function int16FromIpc(bytes) {
  let buffer = null;
  if (Buffer.isBuffer(bytes)) buffer = bytes;
  else if (bytes instanceof ArrayBuffer) buffer = Buffer.from(bytes);
  else if (ArrayBuffer.isView(bytes)) buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  else if (bytes && bytes.type === "Buffer" && Array.isArray(bytes.data)) buffer = Buffer.from(bytes.data);
  if (!buffer || buffer.length % 2 !== 0) throw new Error("Bad audio data.");
  const samples = new Int16Array(buffer.length / 2);
  for (let index = 0; index < samples.length; index += 1) samples[index] = buffer.readInt16LE(index * 2);
  return samples;
}

function openMp3Session(partPath) {
  if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
  const stream = fs.createWriteStream(partPath);
  stream.on("error", () => {});
  return {
    encoder: new (loadEncoderClass())(1, SPEECH_RATE, SPEECH_KBPS),
    stream,
    partPath,
    samples: 0,
  };
}

function writeStream(stream, chunk) {
  if (!chunk.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    stream.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
}

async function writeMp3Samples(session, samples) {
  if (!samples || !samples.length) return;
  session.samples += samples.length;
  await writeStream(session.stream, bytesOf(session.encoder.encodeBuffer(samples)));
}

function abortMp3Session(session) {
  if (!session) return;
  if (!session.stream.destroyed) session.stream.destroy();
  if (session.partPath && fs.existsSync(session.partPath)) {
    try {
      fs.unlinkSync(session.partPath);
    } catch {
      // A later attempt can overwrite the part file.
    }
  }
}

async function finishMp3Session(session, finalPath) {
  if (!session || session.samples < MIN_SPEECH_SAMPLES) {
    abortMp3Session(session);
    throw new Error("This recording is too short to save as an MP3.");
  }
  try {
    await writeStream(session.stream, bytesOf(session.encoder.flush()));
    session.stream.end();
    if (!session.stream.destroyed) await finished(session.stream);
    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    fs.renameSync(session.partPath, finalPath);
  } catch (error) {
    abortMp3Session(session);
    throw error;
  }
}

module.exports = {
  SPEECH_KBPS,
  int16FromIpc,
  openMp3Session,
  writeMp3Samples,
  finishMp3Session,
  abortMp3Session,
};
