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
const crypto = require("crypto");
const { Readable } = require("stream");
const {
  releaseFileName,
  isAllowedReleaseUrl,
  parseGitHubRelease,
  shouldOffer,
  downloadRelease,
  buildApplyScript,
  createAppUpdater,
  LATEST_URL,
} = require("../src/main/app-update");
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

const releaseSha = "ab".repeat(32);
const olderSha = "cd".repeat(32);
assert.strictEqual(releaseFileName("1.3.0"), "Record-Everything-1.3.0-win-x64.exe");
assert.strictEqual(
  isAllowedReleaseUrl(
    "https://github.com/g33kz0rd/record-everything/releases/download/v1.3.0/Record-Everything-1.3.0-win-x64.exe"
  ),
  true
);
assert.strictEqual(isAllowedReleaseUrl("https://github.com/g33kz0rd/record-everything/archive/refs/heads/main.zip"), false);
assert.strictEqual(
  isAllowedReleaseUrl("http://github.com/g33kz0rd/record-everything/releases/download/v1.3.0/Record-Everything-1.3.0-win-x64.exe"),
  false
);
assert.strictEqual(isAllowedReleaseUrl("https://evil.example/Record-Everything-1.3.0-win-x64.exe"), false);
assert.strictEqual(isAllowedReleaseUrl("https://release-assets.githubusercontent.com/github-production-release-asset/file"), true);

const githubRelease = {
  tag_name: "v1.3.0",
  body: "Writes the MP3 itself.\nSHA-256 is checked.",
  published_at: "2026-12-16T03:00:00.000Z",
  assets: [
    {
      name: "Record-Everything-1.3.0-win-x64.exe",
      browser_download_url:
        "https://github.com/g33kz0rd/record-everything/releases/download/v1.3.0/Record-Everything-1.3.0-win-x64.exe",
      size: 120,
      digest: `sha256:${releaseSha}`,
    },
  ],
};
const parsedRelease = parseGitHubRelease(githubRelease);
assert.strictEqual(parsedRelease.version, "1.3.0");
assert.strictEqual(parsedRelease.sha256, releaseSha);
assert.strictEqual(parsedRelease.size, 120);
assert.strictEqual(parsedRelease.notes, "Writes the MP3 itself. SHA-256 is checked.");
assert.strictEqual(parseGitHubRelease("{"), null);
assert.strictEqual(
  parseGitHubRelease({
    ...githubRelease,
    assets: [{ ...githubRelease.assets[0], browser_download_url: "https://evil.example/app.exe" }],
  }),
  null
);
assert.strictEqual(parseGitHubRelease({ ...githubRelease, assets: [{ ...githubRelease.assets[0], digest: "" }] }), null);

const localOld = { version: "1.2.0", sha256: olderSha, publishedAt: "2026-12-15T00:00:00.000Z" };
assert.strictEqual(shouldOffer(parsedRelease, localOld, ""), true);
assert.strictEqual(shouldOffer(parsedRelease, { ...localOld, sha256: releaseSha, version: "1.3.0" }, ""), false);
assert.strictEqual(shouldOffer(parsedRelease, localOld, releaseSha), false);
assert.strictEqual(shouldOffer(parsedRelease, { version: "1.4.0", sha256: olderSha, publishedAt: "" }, ""), false);
assert.strictEqual(shouldOffer(parsedRelease, { version: "1.3.0", sha256: null, publishedAt: "" }, ""), false);
assert.strictEqual(shouldOffer(parsedRelease, { version: "1.2.0", sha256: null, publishedAt: "" }, ""), true);
assert.strictEqual(
  shouldOffer(parsedRelease, { version: "1.3.0", sha256: olderSha, publishedAt: "2026-12-16T04:00:00.000Z" }, ""),
  false
);
assert.strictEqual(
  shouldOffer(parsedRelease, { version: "1.3.0", sha256: olderSha, publishedAt: "2026-12-16T02:00:00.000Z" }, ""),
  true
);

const script = buildApplyScript({
  pid: 42,
  source: path.join(root, "next.exe"),
  dest: path.join(root, "Record-Everything.exe"),
});
assert.ok(script.includes("$pidToWait = 42"));
assert.ok(script.includes("Copy-Item -LiteralPath"));
assert.throws(() => buildApplyScript({ pid: 0, source: path.join(root, "a.exe"), dest: path.join(root, "b.exe") }), /pid/);
assert.throws(
  () => buildApplyScript({ pid: 4, source: path.join(root, "a'.exe"), dest: path.join(root, "b.exe") }),
  /not safe/
);

async function assertUpdateDownload() {
  const bytes = Buffer.from("record-everything-update");
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  const dest = path.join(root, "downloaded.exe");
  const asked = [];
  await downloadRelease({
    url: "https://github.com/g33kz0rd/record-everything/releases/download/v1.3.0/Record-Everything-1.3.0-win-x64.exe",
    dest,
    size: bytes.length,
    sha256: sha,
    request: async (url) => {
      asked.push(url);
      if (asked.length === 1) {
        return {
          statusCode: 302,
          headers: { location: "https://release-assets.githubusercontent.com/asset?token=1" },
          stream: Readable.from([]),
        };
      }
      return {
        statusCode: 200,
        headers: { "content-length": String(bytes.length) },
        stream: Readable.from([bytes]),
      };
    },
  });
  assert.strictEqual(fs.readFileSync(dest).toString(), bytes.toString());
  await assert.rejects(
    () =>
      downloadRelease({
        url: "https://github.com/g33kz0rd/record-everything/releases/download/v1.3.0/Record-Everything-1.3.0-win-x64.exe",
        dest: path.join(root, "evil.exe"),
        size: bytes.length,
        sha256: sha,
        request: async () => ({
          statusCode: 302,
          headers: { location: "https://evil.example/app.exe" },
          stream: Readable.from([]),
        }),
      }),
    /redirect/
  );
  assert.strictEqual(fs.existsSync(path.join(root, "evil.exe")), false);

  const userData = path.join(root, "user-data");
  fs.mkdirSync(userData);
  const calls = { quit: 0, spawned: "" };
  const updater = createAppUpdater({
    platform: "win32",
    packaged: true,
    smoke: false,
    version: () => "1.2.0",
    portableFile: () => path.join(root, "Record-Everything.exe"),
    userData: () => userData,
    pid: 77,
    tempDir: () => root,
    phase: () => "idle",
    fetchJson: async (url) => {
      assert.strictEqual(url, LATEST_URL);
      return {
        ...githubRelease,
        assets: [{ ...githubRelease.assets[0], size: bytes.length, digest: `sha256:${sha}` }],
      };
    },
    hashFile: async () => olderSha,
    request: async () => ({
      statusCode: 200,
      headers: { "content-length": String(bytes.length) },
      stream: Readable.from([bytes]),
    }),
    spawnApply: async (scriptPath) => {
      calls.spawned = fs.readFileSync(scriptPath, "utf8");
    },
    quit: () => {
      calls.quit += 1;
    },
  });
  const offer = await updater.check();
  assert.strictEqual(offer.version, "1.3.0");
  assert.strictEqual(offer.phase, "ready");
  fs.writeFileSync(path.join(root, "Record-Everything.exe"), Buffer.from("old"));
  const installed = await updater.install();
  assert.strictEqual(installed.phase, "downloading");
  assert.strictEqual(calls.quit, 1);
  assert.ok(calls.spawned.includes("$pidToWait = 77"));
  assert.ok(calls.spawned.includes("Record-Everything.exe"));
  const busy = createAppUpdater({
    platform: "win32",
    packaged: true,
    smoke: false,
    version: () => "1.2.0",
    portableFile: () => path.join(root, "Record-Everything.exe"),
    userData: () => path.join(root, "busy-data"),
    pid: 77,
    tempDir: () => root,
    phase: () => "recording",
    fetchJson: async () => githubRelease,
    hashFile: async () => null,
    spawnApply: async () => {
      throw new Error("should not spawn");
    },
    quit: () => {
      throw new Error("should not quit");
    },
  });
  await busy.check();
  const blocked = await busy.install();
  assert.strictEqual(blocked.phase, "error");
  assert.strictEqual(blocked.error, "Stop the recording before updating.");
  const linux = createAppUpdater({
    platform: "linux",
    packaged: true,
    smoke: false,
    version: () => "1.0.0",
    portableFile: () => "",
    userData: () => userData,
    pid: 1,
    tempDir: () => root,
    phase: () => "idle",
    fetchJson: async () => {
      throw new Error("should not fetch");
    },
  });
  assert.strictEqual(await linux.check(), null);
}

assertMedia()
  .then(() => assertMp3())
  .then(() => assertUpdateDownload())
  .then(() => {
    fs.rmSync(root, { recursive: true, force: true });
    console.log("logic tests ok");
  })
  .catch((error) => {
    fs.rmSync(root, { recursive: true, force: true });
    console.error(error);
    process.exit(1);
  });
