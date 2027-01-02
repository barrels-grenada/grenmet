#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const foundationPath = join(rootDir, "packages/ui/src/styles/globals.css");
const barrelsPath = join(rootDir, "packages/ui/src/styles/barrels.css");
const lightRootPattern = /:root\s*\{([^{}]*)\}/u;
const lightActionPattern = /--barrels-color-action:\s*(#[\da-f]{6});/u;
const accentTargets = [
  [
    "packages/email-templates/src/components/palette.ts",
    [/^ {2}(?:accentDefault|letterAction): "([^"]+)"/gmu, 2],
  ],
  [
    "apps/api/fastapi/src/email_colour.py",
    [/^DEFAULT_ACCENT = "([^"]+)"/gmu, 1],
  ],
  [
    "apps/web/bookings/src/lib/brand-colour.ts",
    [/^export const DEFAULT_ACCENT = "([^"]+)"/gmu, 1],
  ],
];
// signal is intentionally absent: it consumes the foundation via
// `@import "@barrelsgd/ui/styles/globals"` (import-based) instead of inlining the
// generated block, so it is always in sync by construction.
const targetPaths = [
  "apps/web/gaa-admin/src/app/globals.css",
  "apps/web/auth/src/app/globals.css",
  "apps/web/docs/src/styles/tailwind.css",
  "apps/web/gms/src/app/globals.css",
].map((path) => join(rootDir, path));

const blockPattern =
  /\/\* BEGIN BARRELS DESIGN SYSTEM V1 \*\/[\s\S]*?\/\* END BARRELS DESIGN SYSTEM V1 \*\//gu;
const darkVariantPattern =
  /^\s*@custom-variant\s+dark\s+\([^;]+;\s*(?:\r?\n)?/gmu;
// A target may keep its own device-following dark variant (#3193: docs has no
// theme boot, so `.dark` is never set). Any `@custom-variant dark` that is not
// the class-based default is kept, and the block's class-based one is dropped
// for that target so the two never compete.
const localDarkVariantPattern =
  /^[ \t]*@custom-variant\s+dark\s+\(\s*@media[^;]+;[ \t]*$/mu;
const blockDarkVariantPattern =
  /^[ \t]*@custom-variant\s+dark\s+\([^;]+;[ \t]*\r?\n?/mu;
const gmDeclarationPattern = /^\s*--gm-[a-z0-9-]+\s*:/imu;

// Hoisted regex literal (useTopLevelRegex). `@source` is included so the
// generated block is inserted AFTER all top-of-file at-rules (e.g. gaa-admin
// has theme-preset @import rules + an @source past the first bare @import).
const tailwindAtRulePattern = /^@(charset|import|plugin|config|source)\b/u;

function normalize(text) {
  return text.replace(/\r\n/gu, "\n").trim();
}

async function readFoundationBlock() {
  const source = await readFile(foundationPath, "utf8");
  const match = source.match(blockPattern);

  if (match?.length !== 1) {
    throw new Error(
      `Expected exactly one design-system foundation block in ${relative(
        rootDir,
        foundationPath
      )}.`
    );
  }

  return match[0].replace(/\r\n/gu, "\n");
}

async function syncLightAction(mode, changed, failures) {
  const css = await readFile(barrelsPath, "utf8");
  const action = css
    .match(lightRootPattern)?.[1]
    .match(lightActionPattern)?.[1];
  if (!action) {
    throw new Error(
      "Expected a hex light --barrels-color-action in barrels.css."
    );
  }

  for (const [path, [pattern, count]] of accentTargets) {
    const target = join(rootDir, path);
    const original = await readFile(target, "utf8");
    if ([...original.matchAll(pattern)].length !== count) {
      failures.push(`${path}: expected ${count} light action copies`);
      continue;
    }
    const next = original.replace(pattern, (declaration, value) =>
      declaration.replace(`"${value}"`, `"${action}"`)
    );
    if (next === original) {
      continue;
    }
    if (mode === "write") {
      await writeFile(target, next, "utf8");
      changed.push(path);
    } else {
      failures.push(`${path}: light Barrels action colour is out of sync`);
    }
  }
}

function stripGeneratedBlock(text) {
  return text
    .replace(blockPattern, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trimStart();
}

// NOTE: This function strips the @custom-variant dark directive so it is not
// duplicated when the generated block is re-inserted. It does NOT strip
// freestanding `.dark { }` CSS rule blocks — those require manual removal and
// are flagged by the audit script's darkMode category (design-system:audit).
function stripLocalDarkVariant(text) {
  return text.replace(darkVariantPattern, (match) =>
    localDarkVariantPattern.test(match) ? match : ""
  );
}

function hasLocalDarkVariant(text) {
  return localDarkVariantPattern.test(text.replace(blockPattern, ""));
}

function blockFor(text, block) {
  return hasLocalDarkVariant(text)
    ? block.replace(blockDarkVariantPattern, "")
    : block;
}

function insertAfterTailwindDirectives(text, block) {
  const lines = text.replace(/\r\n/gu, "\n").split("\n");
  let index = 0;
  // Split point: the last line index belonging to the leading at-rule region
  // (@import / @plugin / @config / @charset / @source and the comments that
  // annotate them). Comments alone do not advance it — only a real directive
  // does — so trailing block-describing comments fall into the tail.
  let splitAt = 0;

  while (index < lines.length) {
    const trimmed = lines[index].trim();

    if (trimmed === "") {
      index += 1;
      continue;
    }

    // Skip comment lines, including multi-line block comments.
    if (trimmed.startsWith("/*")) {
      while (index < lines.length && !lines[index].includes("*/")) {
        index += 1;
      }
      index += 1;
      continue;
    }

    if (tailwindAtRulePattern.test(trimmed)) {
      index += 1;
      splitAt = index;
      continue;
    }

    break;
  }

  const head = lines.slice(0, splitAt).join("\n").trimEnd();
  const tail = lines.slice(splitAt).join("\n").trimStart();

  const result = `${head ? `${head}\n\n` : ""}${block}\n\n${tail}`.trimEnd();
  return `${result}\n`;
}

function syncContent(text, block) {
  const withoutGeneratedBlock = stripGeneratedBlock(text);
  const withoutLocalDarkVariant = stripLocalDarkVariant(withoutGeneratedBlock);
  return insertAfterTailwindDirectives(
    withoutLocalDarkVariant,
    blockFor(withoutLocalDarkVariant, block)
  );
}

function validateContent(text, block) {
  const matches = text.match(blockPattern) ?? [];

  if (matches.length !== 1) {
    return `expected one generated design-system block, found ${matches.length}`;
  }

  if (normalize(matches[0]) !== normalize(blockFor(text, block))) {
    return "generated design-system block is not in sync with @barrelsgd/ui";
  }

  const outsideGeneratedBlock = text.replace(blockPattern, "");

  if (gmDeclarationPattern.test(outsideGeneratedBlock)) {
    return "declares --gm-* outside the generated design-system block";
  }

  return null;
}

async function run() {
  const mode = process.argv.includes("--write") ? "write" : "check";
  const block = await readFoundationBlock();
  const failures = [];
  const changed = [];

  for (const targetPath of targetPaths) {
    const original = await readFile(targetPath, "utf8");
    const relativePath = relative(rootDir, targetPath);

    if (mode === "write") {
      const next = syncContent(original, block);

      if (next !== original.replace(/\r\n/gu, "\n")) {
        await writeFile(targetPath, next, "utf8");
        changed.push(relativePath);
      }

      continue;
    }

    const problem = validateContent(original, block);

    if (problem) {
      failures.push(`${relativePath}: ${problem}`);
    }
  }

  await syncLightAction(mode, changed, failures);

  if (mode === "write" && failures.length === 0) {
    if (changed.length === 0) {
      console.log("Barrels design-system copies are already in sync.");
      return;
    }

    console.log("Synced Barrels design-system copies:");
    for (const path of changed) {
      console.log(`- ${path}`);
    }
    return;
  }

  if (failures.length > 0) {
    console.error("Barrels design-system check failed:");
    for (const failure of failures) {
      console.error(`- ${failure}`);
    }
    console.error("Run `pnpm design-system:sync` to update generated copies.");
    process.exit(1);
  }

  console.log("Barrels design-system copies are in sync.");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
