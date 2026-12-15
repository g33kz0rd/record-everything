const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const root = path.join(__dirname, "..");
const assets = path.join(root, "assets");

const CREAM = [244, 239, 230, 255];
const DARK = [28, 25, 22, 255];
const RED = [226, 59, 43, 255];

function crc32(buffer) {
  let crc = ~0;
  for (let index = 0; index < buffer.length; index += 1) {
    crc ^= buffer[index];
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return png;
}

function insideRoundRect(px, py, width, height, radius) {
  if (px < 0 || py < 0 || px > width || py > height) return false;
  const r = Math.min(radius, width / 2, height / 2);
  const dx = Math.max(Math.abs(px - width / 2) - (width / 2 - r), 0);
  const dy = Math.max(Math.abs(py - height / 2) - (height / 2 - r), 0);
  return dx * dx + dy * dy <= r * r;
}

function inWave(px, py, size) {
  const heights = [0.36, 0.64, 0.94, 0.5];
  const barWidth = size * 0.09;
  const gap = size * 0.065;
  const total = heights.length * barWidth + (heights.length - 1) * gap;
  let left = (size - total) / 2;
  for (const height of heights) {
    const barHeight = size * 0.62 * height;
    const top = (size - barHeight) / 2;
    if (insideRoundRect(px - left, py - top, barWidth, barHeight, barWidth / 2)) return true;
    left += barWidth + gap;
  }
  return false;
}

function sampleIcon(px, py, size) {
  if (!insideRoundRect(px, py, size, size, size * 0.22)) return [0, 0, 0, 0];
  const dot = size * 0.11;
  const dx = px - size * 0.78;
  const dy = py - size * 0.78;
  if (dx * dx + dy * dy <= dot * dot) return RED;
  if (inWave(px, py, size)) return CREAM;
  return DARK;
}

function sampleTray(recording) {
  return (px, py, size) => {
    if (!insideRoundRect(px, py, size, size, size * 0.22)) return [0, 0, 0, 0];
    if (recording) {
      const mark = size * 0.34;
      const origin = (size - mark) / 2;
      if (px >= origin && py >= origin && px <= origin + mark && py <= origin + mark) return CREAM;
      return RED;
    }
    if (inWave(px, py, size)) return CREAM;
    return DARK;
  };
}

function render(size, sample) {
  const rgba = Buffer.alloc(size * size * 4);
  const steps = size >= 64 ? 3 : 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (let sy = 0; sy < steps; sy += 1) {
        for (let sx = 0; sx < steps; sx += 1) {
          const color = sample(x + (sx + 0.5) / steps, y + (sy + 0.5) / steps, size);
          red += color[0];
          green += color[1];
          blue += color[2];
          alpha += color[3];
        }
      }
      const count = steps * steps;
      const offset = (y * size + x) * 4;
      rgba[offset] = Math.round(red / count);
      rgba[offset + 1] = Math.round(green / count);
      rgba[offset + 2] = Math.round(blue / count);
      rgba[offset + 3] = Math.round(alpha / count);
    }
  }
  return rgba;
}

function encodeICO(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const directory = Buffer.alloc(16 * images.length);
  let offset = 6 + directory.length;
  const blobs = [];
  images.forEach((image, index) => {
    const entry = index * 16;
    directory[entry] = image.size >= 256 ? 0 : image.size;
    directory[entry + 1] = image.size >= 256 ? 0 : image.size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(image.png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += image.png.length;
    blobs.push(image.png);
  });
  return Buffer.concat([header, directory, ...blobs]);
}

fs.mkdirSync(assets, { recursive: true });

const iconSizes = [16, 32, 48, 64, 128, 256];
const iconImages = iconSizes.map((size) => ({
  size,
  png: encodePNG(size, size, render(size, sampleIcon)),
}));
fs.writeFileSync(path.join(assets, "icon.png"), iconImages.find((image) => image.size === 256).png);
fs.writeFileSync(path.join(assets, "icon.ico"), encodeICO(iconImages));
fs.writeFileSync(path.join(assets, "tray-idle.png"), encodePNG(32, 32, render(32, sampleTray(false))));
fs.writeFileSync(path.join(assets, "tray-recording.png"), encodePNG(32, 32, render(32, sampleTray(true))));

for (const name of ["icon.png", "icon.ico", "tray-idle.png", "tray-recording.png"]) {
  const full = path.join(assets, name);
  if (fs.statSync(full).size < 100) throw new Error(`Icon looked empty: ${name}`);
}
console.log("Wrote assets/icon.png, icon.ico, and tray icons.");
