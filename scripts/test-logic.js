const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { formatTranscript, extractOutputText } = require("../src/main/text");
const { safeFileName, resolveInside, fileNameFromRecordingUrl } = require("../src/main/safe-path");
const { parseRange, buildFileResponse } = require("../src/main/media-response");
const { normalizeSettings } = require("../src/main/settings-model");
const { uniqueRecordingBase, stamp } = require("../src/main/session");
const { deleteRecording } = require("../src/main/library");
const { formatDuration, formatBytes, shortcutLabel } = require("../src/shared/format");
const { SPEECH_RATE, MIN_SPEECH_SAMPLES, createSpeechResampler } = require("../src/renderer/speech-pcm");
const { GEMINI_URL, buildGeminiPrompt, promptNeedsAudio, geminiResultMessage } = require("../src/main/gemini");
const {
  int16FromIpc,
  openMp3Session,
  writeMp3Samples,
  finishMp3Session,
} = require("../src/main/mp3-session");

assert.strictEqual(formatDuration(0), "00:00:00");
assert.strictEqual(formatDuration(65000), "00:01:05");
assert.strictEqual(formatDuration(3661000), "01:01:01");
assert.strictEqual(formatBytes(512), "512 B");
assert.strictEqual(formatBytes(1536), "1.5 KB");
assert.strictEqual(shortcutLabel("CommandOrControl+Alt+R"), "Ctrl + Alt + R");

assert.strictEqual(formatTranscript({ text: "  hello there  ", words: [] }), "hello there");
assert.strictEqual(
  formatTranscript({
    text: "ignored",
    words: [
      { text: "Hi", speaker: 0 },
      { text: "there", speaker: 0 },
      { text: "Yes", speaker: 1 },
    ],
  }),
  "Speaker 1: Hi there\nSpeaker 2: Yes"
);

assert.strictEqual(extractOutputText({ output_text: "  ok  " }), "ok");
assert.strictEqual(
  extractOutputText({
    output: [{ type: "message", content: [{ type: "output_text", text: "A title" }] }],
  }),
  "A title"
);
assert.strictEqual(extractOutputText({ choices: [{ message: { content: "fallback" } }] }), "fallback");
assert.strictEqual(extractOutputText({}), "");

assert.strictEqual(safeFileName("Recording 2026-12-15 15-04-01.webm"), "Recording 2026-12-15 15-04-01.webm");
assert.strictEqual(safeFileName("../secret.txt"), null);
assert.strictEqual(safeFileName("C:\\secret.txt"), null);
assert.strictEqual(safeFileName("nested/file.webm"), null);
assert.strictEqual(fileNameFromRecordingUrl("recfile://track/?name=note.webm"), "note.webm");
assert.strictEqual(fileNameFromRecordingUrl("recfile://track/?name=../secret.txt"), null);
assert.strictEqual(fileNameFromRecordingUrl("https://example.com/?name=note.webm"), null);

const root = fs.mkdtempSync(path.join(os.tmpdir(), "record-everything-test-"));
const folder = path.join(root, "recordings");
fs.mkdirSync(folder);
const inside = resolveInside(folder, "note.webm");
assert.strictEqual(inside, path.join(folder, "note.webm"));
assert.strictEqual(resolveInside(folder, "../note.webm"), null);

async function assertMedia() {
  fs.writeFileSync(path.join(folder, "note.webm"), Buffer.from("abcdefghij"));
  const full = await buildFileResponse(path.join(folder, "note.webm"), { method: "GET", headers: { get: () => null } });
  assert.strictEqual(full.status, 200);
  assert.strictEqual(Buffer.from(await full.arrayBuffer()).toString(), "abcdefghij");
  const partial = await buildFileResponse(path.join(folder, "note.webm"), {
    method: "GET",
    headers: { get: (name) => (name === "range" ? "bytes=2-5" : null) },
  });
  assert.strictEqual(partial.status, 206);
  assert.strictEqual(partial.headers.get("Content-Range"), "bytes 2-5/10");
  assert.strictEqual(Buffer.from(await partial.arrayBuffer()).toString(), "cdef");
}

assert.strictEqual(parseRange("bytes=0-", 10).end, 9);
assert.strictEqual(parseRange("bytes=bogus", 10), null);

const normalized = normalizeSettings(
  { saveDir: folder, seenTrayHint: true },
  {
    saveDir: path.join(root, "moved"),
    apiBaseUrl: "https://api.x.ai/v1/",
    apiKey: " xai-test ",
    sttModel: "grok-voice-transcribe-2.0",
    summaryModel: "grok-4.7",
    language: "en",
    micGain: 3,
    speakerGain: -1,
    shortcut: "CommandOrControl+Alt+R",
    startMinimized: true,
  }
);
assert.strictEqual(normalized.apiBaseUrl, "https://api.x.ai/v1");
assert.strictEqual(normalized.apiKey, "xai-test");
assert.strictEqual(normalized.micGain, 2);
assert.strictEqual(normalized.speakerGain, 0);
assert.strictEqual(normalized.seenTrayHint, true);
assert.strictEqual(fs.statSync(normalized.saveDir).isDirectory(), true);
assert.throws(() => normalizeSettings(normalized, { language: "english" }), /Language/);
assert.throws(() => normalizeSettings(normalized, { apiBaseUrl: "ftp://example.com" }), /http/);

fs.writeFileSync(path.join(folder, "Recording 2026.webm"), Buffer.from("x"));
assert.strictEqual(uniqueRecordingBase(folder, "Recording 2026"), "Recording 2026-2");
fs.writeFileSync(path.join(folder, "Recording 2026-2.mp3"), Buffer.from("x"));
assert.strictEqual(uniqueRecordingBase(folder, "Recording 2026"), "Recording 2026-3");
assert.strictEqual(stamp(new Date(2026, 11, 15, 9, 4, 2)), "2026-12-15 09-04-02");

fs.writeFileSync(path.join(folder, "Clip.webm"), Buffer.from("abcdef"));
fs.writeFileSync(path.join(folder, "Clip.json"), "{}");
fs.writeFileSync(path.join(folder, "Clip.mp3"), Buffer.from("mp3"));
fs.writeFileSync(path.join(folder, "Clip.mp3.part"), Buffer.from("part"));
deleteRecording(folder, "Clip");
assert.strictEqual(fs.existsSync(path.join(folder, "Clip.webm")), false);
assert.strictEqual(fs.existsSync(path.join(folder, "Clip.json")), false);
assert.strictEqual(fs.existsSync(path.join(folder, "Clip.mp3")), false);
assert.strictEqual(fs.existsSync(path.join(folder, "Clip.mp3.part")), false);

const gemini = new URL(GEMINI_URL);
assert.strictEqual(gemini.protocol, "https:");
assert.strictEqual(gemini.hostname, "gemini.google.com");
assert.strictEqual(promptNeedsAudio("transcribe", "already done"), true);
assert.strictEqual(promptNeedsAudio("summarize", "  "), true);
assert.strictEqual(promptNeedsAudio("summarize", "Hello"), false);
const transcribePrompt = buildGeminiPrompt({
  kind: "transcribe",
  attachName: 'Meet "one".mp3',
  language: "en",
});
assert.ok(transcribePrompt.includes('MP3 named "Meet one.mp3"'));
assert.ok(transcribePrompt.includes("Expected language: en."));
assert.ok(transcribePrompt.includes("Do not summarize."));
const summaryPrompt = buildGeminiPrompt({ kind: "summarize", attachName: "Talk.mp3" });
assert.ok(summaryPrompt.includes('MP3 named "Talk.mp3"'));
assert.ok(summaryPrompt.includes("action items"));
const fromTranscript = buildGeminiPrompt({ kind: "summarize", transcript: "Ship the beta on Friday." });
assert.ok(fromTranscript.includes("Ship the beta on Friday."));
assert.ok(!fromTranscript.includes("attached MP3"));
assert.ok(buildGeminiPrompt({ kind: "summarize", transcript: "x".repeat(100001) }).includes("truncated"));
assert.throws(() => buildGeminiPrompt({ kind: "sing" }), /Gemini/);
assert.ok(geminiResultMessage(true).includes("selected MP3"));
assert.ok(geminiResultMessage(false).includes("Paste the prompt"));

const original = Int16Array.from([0, 1, -1, 32767, -32768]);
const packed = Buffer.alloc(original.length * 2);
for (let index = 0; index < original.length; index += 1) packed.writeInt16LE(original[index], index * 2);
assert.deepStrictEqual(Array.from(int16FromIpc(packed)), Array.from(original));

function fakeBuffer(rate, channels) {
  return {
    sampleRate: rate,
    numberOfChannels: channels.length,
    length: channels[0].length,
    getChannelData(index) {
      return channels[index];
    },
  };
}

const loud = new Float32Array(SPEECH_RATE * 3);
loud.fill(1);
const quiet = new Float32Array(loud.length);
quiet.fill(-1);
const resampler = createSpeechResampler();
const mixed = resampler.push(fakeBuffer(48000, [loud, quiet]));
const mixedTail = resampler.flush();
const mixedAll = new Int16Array(mixed.length + mixedTail.length);
mixedAll.set(mixed, 0);
mixedAll.set(mixedTail, mixed.length);
assert.strictEqual(mixedAll.length, SPEECH_RATE);
assert.ok(mixedAll.every((sample) => Math.abs(sample) <= 1));

const tone = new Float32Array(48000);
tone.fill(1);
const whole = createSpeechResampler();
const head = whole.push(fakeBuffer(48000, [tone.subarray(0, 24000)]));
const rest = whole.push(fakeBuffer(48000, [tone.subarray(24000)]));
const end = whole.flush();
assert.strictEqual(head.length + rest.length + end.length, SPEECH_RATE);
assert.ok(head.every((sample) => sample === 32767));
assert.strictEqual(MIN_SPEECH_SAMPLES, 1600);

function readMp3Frame(buffer) {
  for (let index = 0; index + 3 < buffer.length; index += 1) {
    if (buffer[index] !== 0xff || (buffer[index + 1] & 0xe0) !== 0xe0) continue;
    const version = (buffer[index + 1] >> 3) & 3;
    const layer = (buffer[index + 1] >> 1) & 3;
    const bitrate = (buffer[index + 2] >> 4) & 0xf;
    const sample = (buffer[index + 2] >> 2) & 3;
    if (version === 1 || layer === 0 || bitrate === 0 || bitrate === 15 || sample === 3) continue;
    return { version, layer, bitrate, sample };
  }
  return null;
}

async function assertMp3() {
  const part = path.join(folder, "tone.mp3.part");
  const finalPath = path.join(folder, "tone.mp3");
  const session = openMp3Session(part);
  const samples = new Int16Array(SPEECH_RATE);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.round(Math.sin((2 * Math.PI * 440 * index) / SPEECH_RATE) * 12000);
  }
  await writeMp3Samples(session, samples);
  await finishMp3Session(session, finalPath);
  const encoded = fs.readFileSync(finalPath);
  const frame = readMp3Frame(encoded);
  assert.ok(frame, "mp3 frame");
  assert.strictEqual(frame.version, 2);
  assert.strictEqual(frame.layer, 1);
  assert.strictEqual(frame.bitrate, 8);
  assert.strictEqual(frame.sample, 2);
  assert.strictEqual(fs.existsSync(part), false);

  const tiny = openMp3Session(part);
  await writeMp3Samples(tiny, new Int16Array(800));
  await assert.rejects(() => finishMp3Session(tiny, path.join(folder, "tiny.mp3")), /too short/);
  assert.strictEqual(fs.existsSync(part), false);
}

assertMedia()
  .then(() => assertMp3())
  .then(() => {
    fs.rmSync(root, { recursive: true, force: true });
    console.log("logic tests ok");
  })
  .catch((error) => {
    fs.rmSync(root, { recursive: true, force: true });
    console.error(error);
    process.exit(1);
  });
