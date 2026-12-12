// Build command OpenNext runs for the Workers bundle (open-next.config.ts).
//
// `next build`, then a copy that works around a gap between Next 16.4
// (Turbopack) and @opennextjs/cloudflare 1.20.18: the standalone output omits
// the chunks that only `instrumentation.js` uses, OpenNext copies files from
// the standalone folder only, and so the Worker fails on its first request with
// "ChunkLoadError ... server/instrumentation.js". The trace file next to the
// hook lists those chunks; copy the missing ones into the standalone output.
// Remove this script once OpenNext reads them from `.next` itself (#2653).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const dotNext = join(appDir, ".next");

// `pnpm build` copies MapLibre's web worker into public/ first (it is gitignored
// and OpenNext copies public/ into the assets); do the same here.
const copy = spawnSync("node", ["scripts/copy-maplibre-worker.mjs"], {
  cwd: appDir,
  stdio: "inherit",
});
if (copy.status !== 0) {
  process.exit(copy.status ?? 1);
}

const build = spawnSync("pnpm", ["exec", "next", "build"], {
  cwd: appDir,
  stdio: "inherit",
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const standaloneServer = join(
  dotNext,
  "standalone/apps/web/gaa-admin/.next/server"
);
const traceFile = join(dotNext, "server/instrumentation.js.nft.json");
if (existsSync(traceFile)) {
  const { files } = JSON.parse(readFileSync(traceFile, "utf8"));
  let copied = 0;
  for (const file of files) {
    // Only this app's own build output: dependencies are copied by OpenNext.
    if (!file.startsWith("chunks/")) {
      continue;
    }
    const from = join(dotNext, "server", file);
    const to = join(standaloneServer, file);
    if (existsSync(from) && !existsSync(to)) {
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
      copied += 1;
    }
  }
  console.log(`build-for-workers: copied ${copied} instrumentation chunks`);
}
