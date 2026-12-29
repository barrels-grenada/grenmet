// Gives every style, script, font and icon an address that changes with its
// content (`/style.css?v=3f2a...`). Cloudflare lets browsers keep these files
// for hours, so without it a returning visitor gets the new page with the old
// styles after a release. The files keep their names; only the links change.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const PAGE_LINK =
  /(?<=\s(?:href|src)=")\/([\w./-]+\.(?:css|ico|js|mjs|png|svg|woff2))(?=")/gu;
const STYLE_LINK = /(?<=url\(")\/([\w./-]+)(?="\))/gu;
const SCRIPT_LINK = /(?<=\bfrom ")\.\/([\w.-]+)(?=";)/gu;
// Any other way to load a file of our own, which would keep a plain address.
const MISSED = {
  css: /@import|url\((?!"\/[\w./-]+\?v=)/u,
  js: /\bimport\s*\(|^import\s*["']|^(?:import|export|\}).*\bfrom\s*["'](?!\.\/[\w.-]+\?v=)/mu,
};

const kindOf = (path) => {
  if (path.endsWith(".css")) return "css";
  return path.endsWith(".js") || path.endsWith(".mjs") ? "js" : null;
};

/** Rewrites the links in the built `pages` and in every file they load. */
export function versionAssets(output, pages) {
  const versions = new Map();
  // A file's version covers the files it loads, so those are done first.
  const versionOf = (path) => {
    if (versions.has(path)) {
      const known = versions.get(path);
      if (!known) throw new Error(`${path} loads itself`);
      return known;
    }
    versions.set(path, null);
    const file = new URL(path, output);
    let content = readFileSync(file);
    const kind = kindOf(path);
    if (kind) {
      const text = content
        .toString("utf8")
        .replace(kind === "css" ? STYLE_LINK : SCRIPT_LINK, (link, name) =>
          versioned(link, name)
        );
      if (MISSED[kind].test(text))
        throw new Error(`${path} loads a file in a way that gets no version`);
      writeFileSync(file, text);
      content = text;
    }
    const version = createHash("sha256")
      .update(content)
      .digest("hex")
      .slice(0, 12);
    versions.set(path, version);
    return version;
  };
  const versioned = (link, path) => `${link}?v=${versionOf(path)}`;

  for (const page of pages) {
    const file = new URL(page, output);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(PAGE_LINK, versioned)
    );
  }
}
