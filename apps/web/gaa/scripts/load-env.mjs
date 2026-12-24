// The settings files (.env.production.local, .env.local, .env.production, .env)
// for the build step that runs after `next build`. It calls the loader of
// Next.js itself, so both steps read the same files, in the same order and with
// the same rules, and a variable that is already set always wins.
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";

const appRequire = createRequire(import.meta.url);
// @next/env belongs to next, not to this app: ask next for it.
const nextRequire = createRequire(
  realpathSync(appRequire.resolve("next/package.json"))
);
const { loadEnvConfig } = nextRequire("@next/env");

/** Loads the files of `root` into `process.env`, as a production build does. */
export function loadBuildEnv(root) {
  loadEnvConfig(root, false);
}
