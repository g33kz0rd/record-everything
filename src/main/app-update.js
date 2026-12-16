const crypto = require("crypto");
const { once } = require("events");
const fs = require("fs");
const https = require("https");
const path = require("path");
const { finished } = require("stream/promises");

const LATEST_URL = "https://api.github.com/repos/g33kz0rd/record-everything/releases/latest";
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_RELEASE_BYTES = 400 * 1024 * 1024;
const ASSET_HOSTS = new Set([
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);

function parseVersion(value) {
  const match = String(value || "").trim().match(VERSION);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isNewer(remote, local) {
  const next = parseVersion(remote);
  const current = parseVersion(local);
  if (!next || !current) return false;
  for (let i = 0; i < 3; i += 1) {
    if (next[i] !== current[i]) return next[i] > current[i];
  }
  return false;
}

function releaseFileName(version) {
  if (!parseVersion(version)) throw new Error("release version is not major.minor.patch");
  return `Record-Everything-${String(version).trim()}-win-x64.exe`;
}

function cleanNotes(value) {
  return String(value || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);
}

function cleanPublishedAt(value) {
  const text = String(value || "").trim();
  if (!text || text.length > 40) return "";
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString();
}

function isAllowedReleaseUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;
  if (parsed.pathname.includes("\\") || parsed.pathname.includes("..")) return false;
  if (parsed.hostname === "github.com") {
    return /^\/g33kz0rd\/record-everything\/releases\/download\/v(\d+\.\d+\.\d+)\/Record-Everything-\1-win-x64\.exe$/.test(
      parsed.pathname
    );
  }
  return ASSET_HOSTS.has(parsed.hostname);
}

function downloadUrlFor(version, file) {
  return `https://github.com/g33kz0rd/record-everything/releases/download/v${version}/${file}`;
}

function isExactDownloadUrl(value, version, file) {
  if (!isAllowedReleaseUrl(value)) return false;
  const parsed = new URL(value);
  if (parsed.search || parsed.hash) return false;
  return parsed.pathname === `/g33kz0rd/record-everything/releases/download/v${version}/${file}`;
}

function resolveRedirect(current, location) {
  if (!location || typeof location !== "string") throw new Error("update redirect is missing");
  let next;
  try {
    next = new URL(location, current);
  } catch {
    throw new Error("update redirect is not a URL");
  }
  if (!isAllowedReleaseUrl(next.href)) throw new Error("update redirect is not allowed");
  return next.href;
}

function parseGitHubRelease(body) {
  let data = body;
  if (typeof body === "string") {
    try {
      data = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== "object") return null;
  const tag = String(data.tag_name || "").trim().replace(/^v/, "");
  if (!parseVersion(tag)) return null;
  const file = releaseFileName(tag);
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const asset = assets.find((item) => item && item.name === file);
  if (!asset) return null;
  const url = String(asset.browser_download_url || "");
  if (!isExactDownloadUrl(url, tag, file)) return null;
  const digest = String(asset.digest || "").trim().toLowerCase();
  const sha256 = digest.startsWith("sha256:") ? digest.slice("sha256:".length) : "";
  if (!SHA256.test(sha256)) return null;
  const size = Number(asset.size);
  if (!Number.isInteger(size) || size <= 0 || size > MAX_RELEASE_BYTES) return null;
  return {
    version: tag,
    file,
    url,
    sha256,
    size,
    notes: cleanNotes(data.body),
    publishedAt: cleanPublishedAt(data.published_at),
  };
}

// Same bytes are not an update. A newer published time at the same version is,
// so a rebuild prompts without a version bump. An older feed is not a downgrade.
// A dismissed hash stays quiet until the feed changes. A missing local hash only
// prompts when the feed version is strictly newer.
function shouldOffer(latest, local, dismissedSha) {
  if (!latest?.sha256 || !local?.version || !parseVersion(local.version)) return false;
  if (dismissedSha && dismissedSha === latest.sha256) return false;
  if (latest.sha256 === local.sha256) return false;
  if (isNewer(local.version, latest.version)) return false;
  if (local.publishedAt && latest.publishedAt) {
    const localTime = Date.parse(local.publishedAt);
    const feedTime = Date.parse(latest.publishedAt);
    if (Number.isFinite(localTime) && Number.isFinite(feedTime) && feedTime < localTime) return false;
  }
  if (!local.sha256 && !isNewer(latest.version, local.version)) return false;
  return true;
}

function destroyStream(stream) {
  if (stream && typeof stream.destroy === "function") stream.destroy();
}

function headerValue(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

async function readVerified(stream, dest, { size, sha256, onProgress }) {
  const part = `${dest}.part`;
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const hash = crypto.createHash("sha256");
  const file = fs.createWriteStream(part);
  let received = 0;
  try {
    for await (const chunk of stream) {
      received += chunk.length;
      if (received > size) throw new Error("update file is too large");
      hash.update(chunk);
      if (!file.write(chunk)) await once(file, "drain");
      if (onProgress) onProgress(received, size);
    }
    file.end();
    await finished(file);
  } catch (error) {
    file.destroy();
    destroyStream(stream);
    await fs.promises.rm(part, { force: true }).catch(() => {});
    throw error;
  }
  if (received !== size || hash.digest("hex") !== sha256) {
    await fs.promises.rm(part, { force: true }).catch(() => {});
    throw new Error("update file did not match the release");
  }
  await fs.promises.rename(part, dest);
  return dest;
}

async function downloadRelease({ url, dest, size, sha256, request, onProgress }) {
  if (!isAllowedReleaseUrl(url)) throw new Error("update link was rejected");
  if (!SHA256.test(sha256)) throw new Error("update file did not match the release");
  let current = url;
  for (let hop = 0; hop < 5; hop += 1) {
    const response = await request(current);
    const status = Number(response?.statusCode);
    if (status >= 300 && status < 400) {
      const location = headerValue(response.headers, "location");
      destroyStream(response.stream);
      current = resolveRedirect(current, location);
      continue;
    }
    if (status !== 200) {
      destroyStream(response.stream);
      throw new Error("update download failed");
    }
    const length = headerValue(response.headers, "content-length");
    if (length && Number(length) !== size) {
      destroyStream(response.stream);
      throw new Error("update file is the wrong size");
    }
    return readVerified(response.stream, dest, { size, sha256, onProgress });
  }
  throw new Error("update redirect is not allowed");
}

function buildApplyScript({ pid, source, dest }) {
  const processId = Number(pid);
  if (!Number.isInteger(processId) || processId <= 0) throw new Error("update pid is missing");
  const from = path.resolve(String(source || ""));
  const to = path.resolve(String(dest || ""));
  if (from === to) throw new Error("update source and destination are the same");
  const root = path.parse(to).root;
  if (!path.isAbsolute(to) || path.resolve(to) === root) throw new Error("update destination is not safe");
  if (/[\r\n']/.test(from) || /[\r\n']/.test(to)) throw new Error("update path is not safe");
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    `$pidToWait = ${processId}`,
    `$src = '${from}'`,
    `$dst = '${to}'`,
    "$log = Join-Path (Split-Path -Parent $src) 'apply.log'",
    "function Write-Log($message) { Add-Content -LiteralPath $log -Value $message }",
    'Write-Log "apply start"',
    "try { Wait-Process -Id $pidToWait -Timeout 90 -ErrorAction SilentlyContinue } catch {}",
    "Get-Process -Name 'RecordEverything' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
    "Start-Sleep -Seconds 1",
    "$copied = $false",
    "for ($i = 0; $i -lt 20; $i++) {",
    "  try {",
    "    Copy-Item -LiteralPath $src -Destination $dst -Force",
    "    $copied = $true",
    "    break",
    "  } catch {",
    "    Start-Sleep -Seconds 1",
    "  }",
    "}",
    'if (-not $copied) { Write-Log "copy failed"; exit 1 }',
    'Write-Log "copied"',
    "Start-Process -FilePath $dst -WorkingDirectory (Split-Path -Parent $dst)",
    'Write-Log "launched"',
  ];
  return `${lines.join("\r\n")}\r\n`;
}

function httpsRequest(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: 30000 }, (res) => {
      resolve({ statusCode: res.statusCode, headers: res.headers, stream: res });
    });
    req.on("timeout", () => req.destroy(new Error("update download timed out")));
    req.on("error", reject);
  });
}

function fetchJson(url) {
  if (url !== LATEST_URL) return Promise.reject(new Error("update link was rejected"));
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "record-everything",
        },
        timeout: 20000,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error("update check failed"));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total > 1024 * 1024) {
            res.destroy(new Error("update check failed"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("update check timed out")));
    req.on("error", reject);
  });
}

function hashFile(file) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    if (!file) {
      done(null);
      return;
    }
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    let total = 0;
    stream.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_RELEASE_BYTES) {
        stream.destroy();
        done(null);
        return;
      }
      hash.update(chunk);
    });
    stream.on("error", () => done(null));
    stream.on("end", () => done(hash.digest("hex")));
  });
}

function readState(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const sha256 = String(data?.sha256 || "").toLowerCase();
    const dismissedSha = String(data?.dismissedSha || "").toLowerCase();
    return {
      sha256: SHA256.test(sha256) ? sha256 : "",
      dismissedSha: SHA256.test(dismissedSha) ? dismissedSha : "",
      publishedAt: cleanPublishedAt(data?.publishedAt),
    };
  } catch {
    return { sha256: "", dismissedSha: "", publishedAt: "" };
  }
}

function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = {
    sha256: SHA256.test(state.sha256) ? state.sha256 : "",
    dismissedSha: SHA256.test(state.dismissedSha) ? state.dismissedSha : "",
    publishedAt: cleanPublishedAt(state.publishedAt),
  };
  fs.writeFileSync(file, JSON.stringify(body));
}

function userMessage(error) {
  const text = String(error?.message || "");
  if (/recording/i.test(text)) return "Stop the recording before updating.";
  if (/redirect|rejected/i.test(text)) return "The download link was rejected.";
  if (/timed out/i.test(text)) return "The download timed out. Check the connection and try again.";
  if (/match the release|wrong size|too large/i.test(text)) return "The download did not match the GitHub release.";
  if (/ENOTFOUND|EAI_AGAIN|ECONN|network|download failed|check failed/i.test(text)) {
    return "Couldn't download the update. Check the connection and try again.";
  }
  return "Couldn't install the update.";
}

function createAppUpdater(deps) {
  const enabled = deps.platform === "win32" && deps.packaged && !deps.smoke;
  const statePath = path.join(deps.userData(), "update.json");
  let offer = null;
  let phase = "idle";
  let received = 0;
  let errorMessage = "";
  let lastProgress = 0;

  function snapshot() {
    if (!offer) return null;
    return {
      version: offer.version,
      notes: offer.notes,
      size: offer.size,
      phase: phase === "idle" ? "ready" : phase,
      received,
      total: offer.size,
      error: errorMessage,
    };
  }

  function emit(event) {
    if (typeof deps.onChange === "function") deps.onChange(event, snapshot());
  }

  function clearOffer() {
    offer = null;
    phase = "idle";
    received = 0;
    errorMessage = "";
    emit("clear");
    return null;
  }

  async function localIdentity() {
    const sha256 = await (deps.hashFile || hashFile)(deps.portableFile());
    const state = readState(statePath);
    return {
      version: deps.version(),
      sha256: sha256 || null,
      publishedAt: sha256 && sha256 === state.sha256 ? state.publishedAt : "",
    };
  }

  async function check() {
    if (!enabled || phase === "downloading") return snapshot();
    try {
      const latest = parseGitHubRelease(await (deps.fetchJson || fetchJson)(LATEST_URL));
      if (!latest) return snapshot();
      const local = await localIdentity();
      const state = readState(statePath);
      if (!shouldOffer(latest, local, state.dismissedSha)) {
        if (local.sha256 && local.sha256 === latest.sha256 && latest.publishedAt) {
          writeState(statePath, { ...state, sha256: local.sha256, publishedAt: latest.publishedAt });
        }
        if (offer) return clearOffer();
        return null;
      }
      offer = latest;
      phase = "ready";
      received = 0;
      errorMessage = "";
      emit("offer");
      return snapshot();
    } catch (error) {
      if (typeof deps.log === "function") deps.log(error);
      return snapshot();
    }
  }

  function dismiss() {
    if (!enabled || !offer || phase === "downloading") return snapshot();
    const state = readState(statePath);
    writeState(statePath, { ...state, dismissedSha: offer.sha256 });
    return clearOffer();
  }

  async function install() {
    if (!enabled || !offer) return snapshot();
    if (phase === "downloading") return snapshot();
    if (deps.phase() !== "idle") {
      phase = "error";
      errorMessage = "Stop the recording before updating.";
      emit("error");
      return snapshot();
    }
    const current = offer;
    const destFile = deps.portableFile();
    if (!destFile || !path.isAbsolute(destFile)) {
      phase = "error";
      errorMessage = "Couldn't install the update.";
      emit("error");
      return snapshot();
    }
    phase = "downloading";
    received = 0;
    errorMessage = "";
    emit("progress");
    if (typeof deps.show === "function") deps.show();
    const downloadDir = path.join(deps.tempDir(), "record-everything-update");
    const source = path.join(downloadDir, current.file);
    try {
      await fs.promises.rm(source, { force: true });
      await downloadRelease({
        url: current.url,
        dest: source,
        size: current.size,
        sha256: current.sha256,
        request: deps.request || ((next) => httpsRequest(next, { "User-Agent": "record-everything", Accept: "application/octet-stream" })),
        onProgress: (got, total) => {
          received = got;
          const now = Date.now();
          if (got === total || now - lastProgress > 200) {
            lastProgress = now;
            emit("progress");
          }
        },
      });
      const script = buildApplyScript({ pid: deps.pid, source, dest: destFile });
      const scriptPath = path.join(downloadDir, "apply.ps1");
      await fs.promises.writeFile(scriptPath, script);
      await deps.spawnApply(scriptPath);
      const state = readState(statePath);
      writeState(statePath, { ...state, sha256: current.sha256, publishedAt: current.publishedAt, dismissedSha: "" });
      deps.quit();
      return snapshot();
    } catch (error) {
      phase = "error";
      errorMessage = userMessage(error);
      emit("error");
      return snapshot();
    }
  }

  return { check, install, dismiss, snapshot };
}

module.exports = {
  LATEST_URL,
  MAX_RELEASE_BYTES,
  parseVersion,
  isNewer,
  releaseFileName,
  isAllowedReleaseUrl,
  downloadUrlFor,
  parseGitHubRelease,
  shouldOffer,
  resolveRedirect,
  downloadRelease,
  buildApplyScript,
  createAppUpdater,
  userMessage,
};
