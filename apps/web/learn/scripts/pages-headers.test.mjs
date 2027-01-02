import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { withCspReporting } from "../../../../scripts/ops/csp-report-headers.mjs";
import { tidyIslandOutput } from "./island-output.mjs";

const base = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);

test("the headers stay report-only with no report address (#2348)", () => {
  assert.ok(
    !base.split("\n").some((l) => l.startsWith("  Content-Security-Policy:"))
  );
  const text = withCspReporting(base);
  const policy = text
    .split("\n")
    .find((l) => l.startsWith("  Content-Security-Policy-Report-Only:"));
  assert.ok(policy);
  assert.equal(text, base);
});

const SWITCHED_OFF = /switched off/u;

function builtSite(files) {
  const out = mkdtempSync(path.join(tmpdir(), "learn-out-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(out, name)), { recursive: true });
    writeFileSync(path.join(out, name), text);
  }
  return out;
}

test("a build without the 3D game keeps none of it", () => {
  const clean = builtSite({
    "island/a.webp": "x",
    "index.html": "<p>Learn</p>",
  });
  tidyIslandOutput(clean);
  assert.ok(!existsSync(path.join(clean, "island")));

  const leaked = builtSite({ "_next/static/chunks/a.js": '{"id":"BAR-001"}' });
  assert.throws(() => tidyIslandOutput(leaked), SWITCHED_OFF);

  for (const out of [clean, leaked]) {
    rmSync(out, { force: true, recursive: true });
  }
});

test("a build with the 3D game keeps its pictures", () => {
  const out = builtSite({ "it-lab/island.html": "", "island/a.webp": "x" });
  tidyIslandOutput(out);
  assert.ok(existsSync(path.join(out, "island", "a.webp")));
  rmSync(out, { force: true, recursive: true });
});
