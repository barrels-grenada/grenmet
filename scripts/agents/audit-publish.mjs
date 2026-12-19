#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { command } from "./audit-process.mjs";
import { publishObservations } from "./audit-report.mjs";

// Keep the cause visible in publication.log without leaking credentials.
export function cleanError(error) {
  const text = String(error instanceof Error ? error.message : error)
    .replace(
      /(?<![A-Za-z0-9])(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/gu,
      "[redacted]"
    )
    .replace(/(?<![A-Za-z0-9])(?:Bearer|token)\s+\S+/giu, "[redacted]")
    .replace(/(?:TOKEN|SECRET|PASSWORD|KEY)[=:]\S+/giu, "[redacted]")
    .replace(/\/\/[^/@\s]+@/gu, "//[redacted]@")
    .replace(/[^\x20-\x7e]+/gu, " ")
    .trim();
  return text.slice(0, 300) || "unknown error";
}

export async function publishReport(path, publish) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 4_000_000 || stat.mode % 64)
    throw new Error("Expected a private aggregate report");
  const report = JSON.parse(readFileSync(path, "utf8"));
  return await publishObservations({
    ...report,
    repo: GRENMET_REPO,
    dryRun: !publish,
    // The droplet runner workflow publishes the same keys as this identity, so
    // either path can update the other's issues instead of opening duplicates.
    trustedAuthors: ["github-actions[bot]"],
    runGh: async (args) => {
      const result = await command(["gh", ...args], {
        timeout: 120_000,
        captureLimit: 16_000_000,
      });
      if (result.code !== 0)
        throw new Error(
          `Issue publication unavailable: ${cleanError(result.stderr)}`
        );
      return result.stdout.trim();
    },
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: { input: { type: "string" }, publish: { type: "boolean" } },
  });
  publishReport(values.input, values.publish)
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(`Cause: ${cleanError(error)}`);
      console.error(
        "Audit issue publication unavailable; private evidence retained."
      );
      process.exitCode = 1;
    });
}
