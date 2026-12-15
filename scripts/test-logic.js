const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { formatTranscript, extractOutputText } = require("../src/main/text");
const { safeFileName, resolveInside, fileNameFromRecordingUrl } = require("../src/main/safe-path");
const { parseRange, buildFileResponse } = require("../src/main/media-response");
const { normalizeSettings } = require("../src/main/settings-model");
const { uniqueRecordingBase, stamp } = require("../src/main/session");
const { formatDuration, formatBytes, shortcutLabel } = require("../src/shared/format");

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
assert.strictEqual(stamp(new Date(2026, 11, 15, 9, 4, 2)), "2026-12-15 09-04-02");

assertMedia()
  .then(() => {
    fs.rmSync(root, { recursive: true, force: true });
    console.log("logic tests ok");
  })
  .catch((error) => {
    fs.rmSync(root, { recursive: true, force: true });
    console.error(error);
    process.exit(1);
  });
