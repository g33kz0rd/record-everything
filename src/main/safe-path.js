const path = require("path");

function safeFileName(name) {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 180) return null;
  if (trimmed === "." || trimmed === "..") return null;
  if (/[\\/:\0]/.test(trimmed)) return null;
  if (trimmed !== path.basename(trimmed)) return null;
  return trimmed;
}

function resolveInside(root, name) {
  const safe = safeFileName(name);
  if (!safe || typeof root !== "string" || !root) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, safe);
  if (full !== path.join(base, safe)) return null;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  if (!full.startsWith(prefix)) return null;
  return full;
}

function fileNameFromRecordingUrl(requestUrl) {
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "recfile:") return null;
  if (url.hostname !== "track") return null;
  return safeFileName(url.searchParams.get("name"));
}

module.exports = { safeFileName, resolveInside, fileNameFromRecordingUrl };
