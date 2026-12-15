// Visual baselines: compare each screenshot of a run with the same step
// captured from dev. No image library: a small PNG decoder on node:zlib
// (Chromium screenshots are 8-bit, non-interlaced RGB or RGBA).
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** A pixel differs when any channel moves by more than this (of 255). */
const TOLERANCE = 8;
const CHANNELS = { 2: 3, 6: 4 };

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
};

function readChunks(buffer) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE))
    throw new Error("not a PNG");
  const chunks = [];
  let at = 8;
  while (at + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("latin1", at + 4, at + 8);
    chunks.push({ data: buffer.subarray(at + 8, at + 8 + length), type });
    at += 12 + length;
    if (type === "IEND") break;
  }
  return chunks;
}

function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? out[y * stride + x - bpp] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
      const value = raw[src + x];
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) add = paeth(left, up, upLeft);
      else if (filter !== 0) throw new Error("bad PNG filter");
      out[y * stride + x] = (value + add) & 255;
    }
  }
  return out;
}

/** Decodes a PNG to { width, height, data } with RGBA bytes. */
export function decodePng(buffer) {
  const chunks = readChunks(buffer);
  const header = chunks.find((c) => c.type === "IHDR")?.data;
  if (!header) throw new Error("not a PNG: no header");
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const channels = CHANNELS[header[9]];
  if (header[8] !== 8 || !channels || header[12] !== 0)
    throw new Error("unsupported PNG (need 8-bit RGB/RGBA, not interlaced)");
  const raw = inflateSync(
    Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data))
  );
  const pixels = unfilter(raw, width, height, channels);
  if (channels === 4) return { data: pixels, height, width };
  const data = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < width * height; i++)
    pixels.copy(data, i * 4, i * 3, i * 3 + 3);
  return { data, height, width };
}

const chunk = (type, body) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(typed));
  return Buffer.concat([head, typed, tail]);
};

/** Encodes RGBA bytes as a PNG (used by tests and fixtures). */
export function encodePng({ width, height, data }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++)
    data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Percent (0-100, 1 decimal) of pixels that differ between two PNG buffers. */
export function diffPngs(a, b) {
  const left = decodePng(a);
  const right = decodePng(b);
  if (left.width !== right.width || left.height !== right.height)
    return { percent: 100, sizeMismatch: true };
  const total = left.width * left.height;
  let different = 0;
  for (let i = 0; i < total; i++) {
    const at = i * 4;
    for (let c = 0; c < 4; c++) {
      if (Math.abs(left.data[at + c] - right.data[at + c]) > TOLERANCE) {
        different++;
        break;
      }
    }
  }
  return {
    percent: total === 0 ? 0 : Math.round((different / total) * 1000) / 10,
    sizeMismatch: false,
  };
}

function* eachStep(manifest) {
  for (const flow of manifest.flows)
    for (const run of flow.runs) yield* run.steps;
}

function compareStep(step, baselineDir, outDir) {
  const baseline = join(baselineDir, step.screenshot);
  const current = join(outDir, step.screenshot);
  if (!existsSync(current)) return;
  if (!existsSync(baseline)) {
    step.diff = { status: "new" };
    return;
  }
  try {
    const { percent, sizeMismatch } = diffPngs(
      readFileSync(baseline),
      readFileSync(current)
    );
    step.diff = {
      percent,
      sizeMismatch,
      status: percent > 0 ? "changed" : "same",
    };
  } catch (error) {
    step.diff = { message: String(error.message), status: "error" };
  }
}

/**
 * Adds `diff` ({ status: same | changed | new | error, percent }) to every
 * step that has a screenshot; returns { compared, changed, missing }.
 */
export function applyBaselines(manifest, { baselineDir, outDir }) {
  const summary = { changed: 0, compared: 0, missing: 0 };
  for (const step of eachStep(manifest)) {
    compareStep(step, baselineDir, outDir);
    if (step.diff?.status === "new") summary.missing++;
    if (step.diff?.percent !== undefined) summary.compared++;
    if (step.diff?.status === "changed") summary.changed++;
  }
  return summary;
}

/** Copies this run's screenshots in as the new baseline; returns the count. */
export function promoteBaselines(manifest, { baselineDir, outDir }) {
  let count = 0;
  for (const step of eachStep(manifest)) {
    const from = join(outDir, step.screenshot);
    if (!existsSync(from)) continue;
    const to = join(baselineDir, step.screenshot);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    count++;
  }
  return count;
}

/** Short text for a step's diff, or undefined when there is nothing to say. */
export function diffText(diff) {
  if (!diff) return;
  if (diff.status === "changed")
    return `changed ${diff.percent.toFixed(1)}%${diff.sizeMismatch ? " (size differs)" : ""}`;
  if (diff.status === "new") return "no baseline yet";
  if (diff.status === "error") return "baseline unreadable";
  return "matches baseline";
}
