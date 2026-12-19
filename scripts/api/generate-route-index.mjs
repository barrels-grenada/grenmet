#!/usr/bin/env node
// Writes docs/api/routes.md from apps/api/fastapi/openapi.json.
// Usage: node scripts/api/generate-route-index.mjs [--check]
//   --check  exit 1 when the committed file differs from the rendered output.
// The output goes through Biome's formatter (as packages/api-client formats
// src/gen after kubb), so the committed file passes `biome check`; --check
// compares against that formatted text.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderRouteIndex } from "./route-index.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const specPath = join(root, "apps", "api", "fastapi", "openapi.json");
const outputPath = join(root, "docs", "api", "routes.md");
const STALE =
  "docs/api/routes.md is out of date. Run: pnpm generate:api-routes";

const biomeBin = join(
  root,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "biome.cmd" : "biome"
);

/** Format Markdown exactly as `biome format --write docs/api/routes.md` would. */
export function formatWithBiome(markdown) {
  const result = spawnSync(
    biomeBin,
    ["format", `--stdin-file-path=${outputPath}`],
    {
      cwd: root,
      encoding: "utf8",
      input: markdown,
      maxBuffer: 64 * 1024 * 1024,
    }
  );
  if (result.status !== 0) {
    throw new Error(
      `biome format failed: ${result.error?.message ?? result.stderr}`
    );
  }
  return result.stdout;
}

export function renderFromCommittedSpec() {
  return formatWithBiome(
    renderRouteIndex(JSON.parse(readFileSync(specPath, "utf8")))
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.error("Usage: node scripts/api/generate-route-index.mjs [--check]");
    process.exit(2);
  }
  const rendered = renderFromCommittedSpec();
  if (args[0] === "--check") {
    let committed = null;
    try {
      committed = readFileSync(outputPath, "utf8");
    } catch {
      committed = null;
    }
    if (committed === rendered) {
      console.log("docs/api/routes.md is up to date.");
    } else {
      console.error(STALE);
      process.exitCode = 1;
    }
  } else {
    writeFileSync(outputPath, rendered);
    console.log("Wrote docs/api/routes.md");
  }
}
