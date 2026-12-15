const fs = require("fs");
const path = require("path");
const { extractOutputText, formatTranscript } = require("./text");

const MAX_AUDIO_BYTES = 500 * 1024 * 1024;
const MAX_TRANSCRIPT_CHARS = 180000;

function requireKey(settings) {
  if (!settings?.apiKey) {
    throw new Error("Add an API key in Settings. Create one at https://console.x.ai.");
  }
}

function endpoint(base, pathname) {
  return `${String(base || "").replace(/\/+$/, "")}${pathname}`;
}

async function readBody(response) {
  const raw = await response.text();
  if (!raw) return { raw: "", data: null };
  try {
    return { raw, data: JSON.parse(raw) };
  } catch {
    return { raw, data: null };
  }
}

function errorDetail(data, raw) {
  if (!data) return raw.slice(0, 400);
  if (typeof data.error === "string") return data.error.slice(0, 400);
  if (typeof data.error?.message === "string") return data.error.message.slice(0, 400);
  if (typeof data.message === "string") return data.message.slice(0, 400);
  return raw.slice(0, 400);
}

async function postJson(url, apiKey, payload, timeoutMs) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const { raw, data } = await readBody(response);
  if (!response.ok) {
    throw new Error(`Service responded ${response.status}: ${errorDetail(data, raw)}`);
  }
  return data;
}

async function fileBlob(filePath) {
  if (typeof fs.openAsBlob === "function") {
    return fs.openAsBlob(filePath, { type: "audio/webm" });
  }
  const buffer = await fs.promises.readFile(filePath);
  return new Blob([buffer], { type: "audio/webm" });
}

async function transcribeFile(filePath, settings) {
  requireKey(settings);
  const size = fs.statSync(filePath).size;
  if (size < 64) throw new Error("This recording file is empty.");
  if (size > MAX_AUDIO_BYTES) {
    throw new Error("This recording is over 500 MB, which is the transcription limit.");
  }

  const form = new FormData();
  form.append("model", settings.sttModel);
  form.append("diarize", "true");
  if (settings.language) {
    form.append("language", settings.language);
    form.append("format", "true");
  }
  const blob = await fileBlob(filePath);
  form.append("file", blob, path.basename(filePath));

  const response = await fetch(endpoint(settings.apiBaseUrl, "/stt"), {
    method: "POST",
    headers: { Authorization: `Bearer ${settings.apiKey}` },
    body: form,
    signal: AbortSignal.timeout(60 * 60 * 1000),
  });
  const { raw, data } = await readBody(response);
  if (!response.ok) {
    throw new Error(`Service responded ${response.status}: ${errorDetail(data, raw)}`);
  }
  const transcript = formatTranscript(data);
  if (!transcript) throw new Error("The transcription was empty.");
  return transcript;
}

async function summarizeText(transcript, settings) {
  requireKey(settings);
  const cleaned = String(transcript || "").trim();
  if (!cleaned) throw new Error("Transcribe the recording before summarizing it.");
  let body = cleaned;
  if (body.length > MAX_TRANSCRIPT_CHARS) {
    body = `${body.slice(0, MAX_TRANSCRIPT_CHARS)}\n\n[The transcript was truncated to fit the request.]`;
  }

  const data = await postJson(
    endpoint(settings.apiBaseUrl, "/responses"),
    settings.apiKey,
    {
      model: settings.summaryModel,
      store: false,
      input: [
        {
          role: "system",
          content:
            "You summarize transcripts from a desktop recorder that captures a microphone and the computer's speakers together. Write a one-line title, a short paragraph of what the recording is about, key points as bullets, and action items or \"None\". Keep names, numbers, and decisions. Do not invent anything that is not in the transcript. If the transcript is empty or unusable, say so.",
        },
        { role: "user", content: body },
      ],
    },
    10 * 60 * 1000
  );
  const summary = extractOutputText(data);
  if (!summary) throw new Error("The summary was empty.");
  return summary;
}

async function checkKey(settings) {
  requireKey(settings);
  const data = await postJson(
    endpoint(settings.apiBaseUrl, "/responses"),
    settings.apiKey,
    {
      model: settings.summaryModel,
      store: false,
      input: "Reply with the single word ok.",
    },
    60 * 1000
  );
  const text = extractOutputText(data);
  if (!text) throw new Error("The service returned an empty response.");
  return text;
}

module.exports = { transcribeFile, summarizeText, checkKey };
