import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  applyBaselines,
  diffPngs,
  encodePng,
  promoteBaselines,
} from "./baseline.mjs";
import { buildComment } from "./comment.mjs";
import { renderFilmstrip } from "./filmstrip.mjs";

const RE_CHANGED = /changed 25\.0%/u;
const RE_NEW = /no baseline/iu;
const RE_NOT_PNG = /not a PNG/u;

const solid = (width, height, [r, g, b], paint) => {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data.set([r, g, b, 255], i * 4);
  }
  paint?.(data, width);
  return encodePng({ data, height, width });
};
const paintQuarter = (data, width) => {
  // Top-left 2x2 of a 4x4 image turns black.
  for (let y = 0; y < 2; y++)
    for (let x = 0; x < 2; x++) data.set([0, 0, 0, 255], (y * width + x) * 4);
};

test("diffPngs: identical images differ by 0, a quarter repainted by 25", () => {
  const a = solid(4, 4, [255, 255, 255]);
  assert.equal(diffPngs(a, solid(4, 4, [255, 255, 255])).percent, 0);
  const b = solid(4, 4, [255, 255, 255], paintQuarter);
  assert.equal(diffPngs(a, b).percent, 25);
});

test("diffPngs: tiny colour noise is under the tolerance", () => {
  const a = solid(4, 4, [255, 255, 255]);
  assert.equal(diffPngs(a, solid(4, 4, [253, 254, 255])).percent, 0);
});

test("diffPngs: different sizes are a full change; junk is rejected", () => {
  const result = diffPngs(solid(4, 4, [1, 2, 3]), solid(4, 6, [1, 2, 3]));
  assert.equal(result.percent, 100);
  assert.equal(result.sizeMismatch, true);
  assert.throws(() => diffPngs(Buffer.from("nope"), solid(1, 1, [0, 0, 0])), RE_NOT_PNG);
});

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), "baseline-"));
  const out = join(root, "pr-1", "abc");
  const base = join(root, "baseline");
  mkdirSync(join(out, "app"), { recursive: true });
  mkdirSync(join(base, "app"), { recursive: true });
  return { base, out };
};
const manifestFor = (...files) => ({
  baseUrls: {},
  flows: [
    {
      app: "app",
      id: "f",
      name: "Flow",
      runs: [
        {
          steps: files.map((screenshot) => ({
            durationMs: 1,
            hops: [],
            label: "Step",
            screenshot,
          })),
          viewport: { height: 4, name: "phone", width: 4 },
        },
      ],
    },
  ],
  generatedAt: "x",
  title: "t",
});

test("applyBaselines marks same, changed and new steps", () => {
  const { base, out } = setup();
  const white = solid(4, 4, [255, 255, 255]);
  const quarter = solid(4, 4, [255, 255, 255], paintQuarter);
  writeFileSync(join(out, "app/a.png"), white);
  writeFileSync(join(base, "app/a.png"), white);
  writeFileSync(join(out, "app/b.png"), quarter);
  writeFileSync(join(base, "app/b.png"), white);
  writeFileSync(join(out, "app/c.png"), white);
  const manifest = manifestFor("app/a.png", "app/b.png", "app/c.png");
  const summary = applyBaselines(manifest, { baselineDir: base, outDir: out });
  const steps = manifest.flows[0].runs[0].steps;
  assert.deepEqual(
    steps.map((s) => s.diff.status),
    ["same", "changed", "new"]
  );
  assert.equal(steps[1].diff.percent, 25);
  assert.deepEqual(summary, { changed: 1, compared: 2, missing: 1 });
  const html = renderFilmstrip(manifest);
  assert.match(html, RE_CHANGED);
  assert.match(html, RE_NEW);
  const body = buildComment({ manifest, sha: "abcdef012", url: "http://h/" });
  assert.match(body, RE_CHANGED);
});

test("applyBaselines survives an unreadable baseline", () => {
  const { base, out } = setup();
  writeFileSync(join(out, "app/a.png"), solid(4, 4, [0, 0, 0]));
  writeFileSync(join(base, "app/a.png"), "garbage");
  const manifest = manifestFor("app/a.png");
  applyBaselines(manifest, { baselineDir: base, outDir: out });
  assert.equal(manifest.flows[0].runs[0].steps[0].diff.status, "error");
});

test("promoteBaselines copies the screenshots into the baseline dir", () => {
  const { base, out } = setup();
  writeFileSync(join(out, "app/a.png"), solid(4, 4, [9, 9, 9]));
  const count = promoteBaselines(manifestFor("app/a.png", "app/missing.png"), {
    baselineDir: base,
    outDir: out,
  });
  assert.equal(count, 1);
  assert.equal(diffPngs(solid(4, 4, [9, 9, 9]), readFileSync(join(base, "app/a.png"))).percent, 0);
});
