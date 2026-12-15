// Visual baselines: compare each screenshot of a run with the same step
// captured from dev. No image library: a small PNG decoder on node:zlib
// (Chromium screenshots are 8-bit, non-interlaced RGB or RGBA).
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** A pixel differs when any channel moves by more than this (of 255). */
const TOLERANCE = 8;
const CHANNELS = { 2: 3, 6: 4 };
const MAX_SIDE = 20_000;
const MAX_PIXELS = 200_000_000;
const STEP_FILE = /^(.*)-\d\d\.png$/u;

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

const predict = (filter, left, up, upLeft) => {
  if (filter === 0) return 0;
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return Math.floor((left + up) / 2);
  if (filter === 4) return paeth(left, up, upLeft);
  throw new Error("bad PNG filter");
};

function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  const sample = (x, y) => (x < 0 || y < 0 ? 0 : out[y * stride + x]);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const add = predict(
        filter,
        sample(x - bpp, y),
        sample(x, y - 1),
        sample(x - bpp, y - 1)
      );
      // A Buffer store wraps modulo 256, as PNG filtering requires.
      out[y * stride + x] = raw[src + x] + add;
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
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_SIDE ||
    height > MAX_SIDE ||
    width * height > MAX_PIXELS
  )
    throw new Error("unsupported PNG (size out of range)");
  const expected = (width * channels + 1) * height;
  const raw = inflateSync(
    Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data)),
    { maxOutputLength: expected }
  );
  if (raw.length !== expected) throw new Error("bad PNG: data length");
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

/** Removes baseline step files of a flow that this run no longer has. */
function pruneStale(baselineDir, kept) {
  const prefixes = new Map();
  for (const rel of kept) {
    const match = STEP_FILE.exec(basename(rel));
    if (match) prefixes.set(join(dirname(rel), match[1]), dirname(rel));
  }
  for (const [prefix, dir] of prefixes) {
    const dirPath = join(baselineDir, dir);
    if (!existsSync(dirPath)) continue;
    for (const name of readdirSync(dirPath)) {
      const rel = join(dir, name);
      const match = STEP_FILE.exec(name);
      if (match && join(dir, match[1]) === prefix && !kept.has(rel))
        unlinkSync(join(baselineDir, rel));
    }
  }
}

/**
 * Copies this run's screenshots in as the new baseline and prunes step files
 * of the same flow and viewport that this run no longer produces.
 */
export function promoteBaselines(manifest, { baselineDir, outDir }) {
  let count = 0;
  const kept = new Set();
  for (const step of eachStep(manifest)) {
    const from = join(outDir, step.screenshot);
    if (!existsSync(from)) continue;
    kept.add(step.screenshot);
    const to = join(baselineDir, step.screenshot);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    count++;
  }
  pruneStale(baselineDir, kept);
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
