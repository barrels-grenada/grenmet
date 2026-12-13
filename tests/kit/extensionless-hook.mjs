// A Node resolve hook for the kit's unit tests. The kit imports its siblings
// without a file extension (Playwright resolves them), which Node does not, so a
// test that loads session.ts registers this hook first. It maps a relative,
// extensionless specifier to its .ts file and leaves everything else alone.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HAS_EXTENSION = /\.[cm]?[jt]s$/u;

export function resolve(specifier, context, next) {
  const relative = specifier.startsWith("./") || specifier.startsWith("../");
  if (relative && !HAS_EXTENSION.test(specifier)) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(fileURLToPath(candidate))) {
      return next(candidate.href, context);
    }
  }
  return next(specifier, context);
}
