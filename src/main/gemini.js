const GEMINI_URL = "https://gemini.google.com/app";
const MAX_TRANSCRIPT_CHARS = 100000;

function languageLine(language) {
  const code = String(language || "").trim();
  return code ? `Expected language: ${code}.` : "";
}

function cleanName(name) {
  const cleaned = String(name || "recording.mp3").replace(/"/g, "").trim();
  return cleaned || "recording.mp3";
}

function promptNeedsAudio(kind, transcript) {
  if (kind === "transcribe") return true;
  return !String(transcript || "").trim();
}

function buildGeminiPrompt({ kind, attachName, transcript, language }) {
  const mode = kind === "summarize" ? "summarize" : kind === "transcribe" ? "transcribe" : "";
  if (!mode) throw new Error("Unknown Gemini request.");
  const lang = languageLine(language);
  const spoken = String(transcript || "").trim();

  if (mode === "summarize" && spoken) {
    let body = spoken;
    if (body.length > MAX_TRANSCRIPT_CHARS) {
      body = `${body.slice(0, MAX_TRANSCRIPT_CHARS)}\n\n[The transcript was truncated to fit the prompt.]`;
    }
    const lines = [
      "Summarize this transcript from a desktop recording that mixes a microphone and the computer's speakers.",
    ];
    if (lang) lines.push(lang);
    lines.push(
      "Write a one-line title, a short paragraph of what the recording is about, key points as bullets, and action items or \"None\".",
      "Keep names, numbers, and decisions. Do not invent anything that is not in the transcript.",
      "",
      "Transcript:",
      body
    );
    return lines.join("\n");
  }

  const name = cleanName(attachName);
  if (mode === "transcribe") {
    const lines = [
      `Transcribe the attached MP3 named "${name}". It is one recording that mixes a microphone and the computer's speakers.`,
    ];
    if (lang) lines.push(lang);
    lines.push(
      "Write the full transcript with punctuation. When people take turns, label them Speaker 1, Speaker 2, and so on.",
      "Keep names, numbers, and the words that were said. Do not summarize. Do not add anything that was not spoken. Mark unclear words as [unclear]."
    );
    return lines.join("\n");
  }

  const lines = [
    `Listen to the attached MP3 named "${name}". It is one recording that mixes a microphone and the computer's speakers.`,
  ];
  if (lang) lines.push(lang);
  lines.push(
    "Write a one-line title, a short paragraph of what the recording is about, key points as bullets, and action items or \"None\".",
    "Keep names, numbers, and decisions. Do not invent anything that is not in the recording."
  );
  return lines.join("\n");
}

function geminiResultMessage(attached) {
  if (attached) return "Prompt copied. Gemini is open. Attach the selected MP3, then paste the prompt.";
  return "Prompt copied. Gemini is open. Paste the prompt.";
}

module.exports = {
  GEMINI_URL,
  MAX_TRANSCRIPT_CHARS,
  promptNeedsAudio,
  buildGeminiPrompt,
  geminiResultMessage,
};
