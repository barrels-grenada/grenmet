import { globSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const worker = new URL("./shell-worker.js", import.meta.url);
const apps = fileURLToPath(new URL("../../../apps/pwa", import.meta.url));

// Every app that keeps a copy. The others write their worker during the build.
await Promise.all(
  globSync("*/public/sw.js", { cwd: apps }).map((path) =>
    copyFile(worker, join(apps, path))
  )
);
