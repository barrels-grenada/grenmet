// A build that leaves the Digital Grenada game out must not publish any of it.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

// The first question's number: it is in the game's script and nowhere else.
const MARKER = "BAR-001";
const TEXT_FILE = /\.(?:html|js|json|txt)$/u;

/**
 * Decided from what `next build` wrote, not from the environment: this runs in
 * plain Node, which does not read `.env.local` as Next.js does.
 */
export function tidyIslandOutput(out) {
  if (existsSync(path.join(out, "it-lab", "island.html"))) {
    return;
  }
  // The pictures are public files, so Next.js copies them into every build.
  rmSync(path.join(out, "island"), { force: true, recursive: true });
  const left = readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && TEXT_FILE.test(f.name))
    .map((f) => path.join(f.parentPath, f.name))
    .filter((file) => readFileSync(file, "utf8").includes(MARKER));
  if (left.length > 0) {
    throw new Error(
      `The 3D game is switched off but its questions were built into:\n${left.join("\n")}`
    );
  }
}
