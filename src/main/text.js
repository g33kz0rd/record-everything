function formatTranscript(result) {
  const words = Array.isArray(result?.words) ? result.words : [];
  const hasSpeakers = words.some((word) => Number.isInteger(word?.speaker));
  if (!hasSpeakers) {
    return typeof result?.text === "string" ? result.text.trim() : "";
  }

  const lines = [];
  let speaker = null;
  let parts = [];
  const flush = () => {
    if (!parts.length) return;
    const label = Number.isInteger(speaker) ? `Speaker ${speaker + 1}` : "Speaker";
    lines.push(`${label}: ${parts.join(" ").replace(/\s+/g, " ").trim()}`);
    parts = [];
  };

  for (const word of words) {
    const text = String(word?.text ?? "").trim();
    if (!text) continue;
    if (word.speaker !== speaker) {
      flush();
      speaker = word.speaker;
    }
    parts.push(text);
  }
  flush();
  return lines.join("\n");
}

function extractOutputText(data) {
  if (!data || typeof data !== "object") return "";
  if (typeof data.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }

  const chunks = [];
  if (Array.isArray(data.output)) {
    for (const item of data.output) {
      const content = item?.content;
      if (typeof content === "string" && content.trim()) chunks.push(content.trim());
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (part?.type === "output_text" && typeof part.text === "string" && part.text.trim()) {
          chunks.push(part.text.trim());
        }
      }
    }
  }
  if (chunks.length) return chunks.join("\n\n");

  const choice = data.choices?.[0]?.message?.content;
  if (typeof choice === "string" && choice.trim()) return choice.trim();
  return "";
}

module.exports = { formatTranscript, extractOutputText };
