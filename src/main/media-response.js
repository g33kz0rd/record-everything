const fs = require("fs");
const { Readable } = require("stream");

function parseRange(header, size) {
  if (!header) return { start: 0, end: Math.max(0, size - 1), partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!match || size <= 0) return null;
  let start;
  let end;
  if (match[1] === "" && match[2] === "") return null;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Number(match[2]);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < 0 || start >= size || end < start) return null;
  end = Math.min(end, size - 1);
  return { start, end, partial: true };
}

function buildFileResponse(filePath, request) {
  const stat = fs.statSync(filePath);
  const size = stat.size;
  const method = String(request?.method || "GET").toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range",
        "Access-Control-Max-Age": "600",
      },
    });
  }

  if (size === 0) {
    return new Response(method === "HEAD" ? null : new Uint8Array(), {
      status: 200,
      headers: {
        "Content-Type": "audio/webm",
        "Content-Length": "0",
        "Accept-Ranges": "bytes",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    });
  }

  const range = parseRange(request?.headers?.get?.("range"), size);
  if (!range) {
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${size}`,
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  const headers = {
    "Content-Type": "audio/webm",
    "Content-Length": String(range.end - range.start + 1),
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  };
  if (range.partial) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
  if (method === "HEAD") {
    return new Response(null, { status: range.partial ? 206 : 200, headers });
  }

  const nodeStream = fs.createReadStream(filePath, { start: range.start, end: range.end });
  return new Response(Readable.toWeb(nodeStream), {
    status: range.partial ? 206 : 200,
    headers,
  });
}

module.exports = { parseRange, buildFileResponse };
