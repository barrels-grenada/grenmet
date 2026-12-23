const SPECIALS = /[.+^${}()|[\]\\]/gu;
const LEADING_SLASH = /^\//u;
const TRAILING_SLASH = /\/$/u;
const WHITESPACE = /\s+/u;

// A small gitignore-style matcher: anchored when it has a leading or inner
// slash, `*` within a segment, `**` across segments, a trailing slash for a
// directory.
function toRegExp(pattern) {
  const directory = pattern.endsWith("/");
  const anchored = pattern.slice(0, -1).includes("/");
  const body = pattern
    .replace(LEADING_SLASH, "")
    .replace(TRAILING_SLASH, "")
    .replace(SPECIALS, "\\$&")
    .replaceAll("**/", "\u0000")
    .replaceAll("**", "\u0001")
    .replaceAll("*", "[^/]*")
    .replaceAll("\u0001", ".*")
    .replaceAll("\u0000", "(?:.*/)?");
  const start = anchored ? "^" : "(?:^|/)";
  return new RegExp(`${start}${body}${directory ? "/.*" : "(?:/.*)?"}$`, "su");
}

const OWNER = /^@[\w.-]+(?:\/[\w.-]+)?$/u;
const PATTERN = /^[\w./*-]+$/u;
const COMMENT = /\s+#.*$/u;

// Accept the repository's pattern subset. Unsupported syntax must stop a merge.
export function parseCodeowners(text) {
  const rules = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(COMMENT, "");
    if (!line || line.startsWith("#")) continue;
    const [pattern, ...owners] = line.split(WHITESPACE);
    if (
      !PATTERN.test(pattern) ||
      pattern === "/" ||
      pattern.includes("//") ||
      owners.some((owner) => !OWNER.test(owner))
    )
      throw new Error("Invalid CODEOWNERS rule");
    rules.push({ owners, regexp: toRegExp(pattern) });
  }
  if (!rules.length) throw new Error("Empty CODEOWNERS");
  return (file) =>
    rules.findLast((rule) => rule.regexp.test(file))?.owners ?? [];
}
