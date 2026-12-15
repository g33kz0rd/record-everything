const fs = require("fs");
const path = require("path");
const { DEFAULTS, normalizeSettings } = require("./settings-model");

function loadSettings(file, defaultDir) {
  const base = { ...DEFAULTS, saveDir: defaultDir };
  const fallback = () => {
    fs.mkdirSync(base.saveDir, { recursive: true });
    return { ...base };
  };
  if (!fs.existsSync(file)) return fallback();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const next = normalizeSettings(base, parsed);
    next.seenTrayHint = Boolean(parsed.seenTrayHint);
    fs.mkdirSync(next.saveDir, { recursive: true });
    return next;
  } catch {
    return fallback();
  }
}

function saveSettings(file, settings) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.settings-${process.pid}.tmp`);
  const payload = { ...settings };
  delete payload.loadError;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    // Windows may ignore POSIX modes. The file still stays in the user profile.
  }
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Same as above.
  }
  return payload;
}

module.exports = { loadSettings, saveSettings };
