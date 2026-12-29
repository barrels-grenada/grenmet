import { copyFile } from "node:fs/promises";

const worker = new URL("./shell-worker.js", import.meta.url);
const apps = ["bus", "carpark", "salesbus", "shopkeeper"];

await Promise.all(
  apps.map((app) =>
    copyFile(
      worker,
      new URL(`../../../apps/pwa/${app}/public/sw.js`, import.meta.url)
    )
  )
);
