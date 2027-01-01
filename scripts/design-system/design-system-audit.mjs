#!/usr/bin/env node

import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Not scanned: cms (Payload's own admin UI) and
// babydoll (a client brand in plain CSS, outside the token contract).
const webApps = [
  {
    name: "@barrelsgd/ui",
    note: "Shared primitives should stay token-clean; generated foundation blocks are masked before scanning.",
    root: "packages/ui",
  },
  {
    name: "gaa-admin",
    note: "Template-origin theme scales are expected to be noisy; treat them as migration debt.",
    root: "apps/web/gaa-admin",
  },
  { name: "admin", root: "apps/web/admin" },
  { name: "auth", root: "apps/web/auth" },
  { name: "cap", root: "apps/web/cap" },
  {
    name: "barrels",
    note: "Manrope and device-based dark mode are documented lane choices. SVG artwork uses its own fills.",
    root: "apps/web/barrels",
  },
  {
    name: "docs",
    note: "Docs-template styling is expected to be noisy; review global shell colors first.",
    root: "apps/web/docs",
  },
  {
    name: "elections",
    note: "--el-* party, referendum and map colours are data colours by design (docs/design/elections.md).",
    root: "apps/web/elections",
  },
  {
    name: "events",
    note: "Barrels Events brand; Bricolage Grotesque display face is a documented lane choice (docs/design/events.md).",
    root: "apps/web/events",
  },
  { name: "bookings", root: "apps/web/bookings" },
  { name: "account", root: "apps/web/account" },
  { name: "gmsdash", root: "apps/web/gmsdash" },
  { name: "mbia", root: "apps/web/mbia" },
  { name: "signal", root: "apps/web/signal" },
  {
    name: "gms",
    note: "Pilot app for the first foundation cleanup pass.",
    root: "apps/web/gms",
  },
];

const generatedBlockPattern =
  /\/\* BEGIN BARRELS DESIGN SYSTEM V1 \*\/[\s\S]*?\/\* END BARRELS DESIGN SYSTEM V1 \*\//gu;

const sourceExtensions = new Set([
  ".css",
  ".js",
  ".jsx",
  ".mdx",
  ".ts",
  ".tsx",
]);

const barrelsExtensions = new Set([".html", ".mjs", ".svg"]);

const ignoredDirectories = new Set([
  ".git",
  ".next",
  ".source",
  ".turbo",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "public",
]);

const categoryLabels = {
  colors: "Hard-coded colors",
  darkMode: "System-preference theme hooks",
  localTokens: "Local theme tokens not mapped to the design system",
  radius: "Arbitrary radius values",
  shadows: "App-local shadows/elevation",
  spacing: "Arbitrary spacing, sizing, or layout values",
  typography: "Font and typography drift",
};

const semanticTokenPattern =
  /var\(--(?:background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent|accent-foreground|destructive|destructive-foreground|border|input|ring|sidebar|sidebar-[a-z-]+|radius)\)/u;

const colorValuePattern =
  /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^)]*\)|\bcolor-mix\([^)]*\)/gu;
// Four decimal digits in prose are issue references. CSS declarations,
// arbitrary utilities and quoted literals can still use numeric #RGBA.
const numericShortHexPattern = /^#\d{4}$/u;
const shortHexValuePrefix =
  /(?:^|[;{])\s*[\w-]+\s*:[^;{}]*$|(?:\b(?:fill|stroke|content|color)=|\s=\s*)["'`]$|-\[$/u;
const stylesheetCommentPattern = /\/\*[\s\S]*?\*\//gu;
const markupCommentPattern = /<!--[\s\S]*?-->/gu;
const arbitraryColorPattern =
  /\b(?:bg|text|border|from|via|to|fill|stroke|ring|outline|decoration|accent|caret)-\[[^\]\n]+\]/gu;
const nextFontImportPattern =
  /import\s*\{\s*([^}]+)\s*\}\s*from\s*["']next\/font\/google["']/gu;
const fontFamilyPattern = /\bfont-family\s*:\s*([^;]+);/giu;
const fontTokenPattern = /--font-[a-z0-9-]+\s*:\s*([^;]+);/giu;
const typographyDeclarationPattern =
  /\b(?:font-size|line-height|letter-spacing)\s*:\s*([^;]+);/giu;
const arbitraryTypographyPattern = /\b(?:text|leading|tracking)-\[[^\]\n]+\]/gu;
const arbitrarySpacingPattern =
  /\b-?(?:m[trblxy]?|p[trblxy]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|w|h|min-w|max-w|min-h|max-h|size|basis|translate-[xy]|scroll-m[trblxy]?|scroll-p[trblxy]?|border|outline-offset)-\[[^\]\n]+\]/gu;
const cssSpacingDeclarationPattern =
  /\b(?:margin|margin-inline|margin-block|margin-top|margin-right|margin-bottom|margin-left|padding|padding-inline|padding-block|padding-top|padding-right|padding-bottom|padding-left|gap|row-gap|column-gap)\s*:\s*([^;]+);/giu;
const arbitraryRadiusPattern = /\brounded(?:-[a-z0-9]+)?-\[[^\]\n]+\]/gu;
const cssRadiusDeclarationPattern = /\bborder-radius\s*:\s*([^;]+);/giu;
const shadowPattern =
  /\bshadow-\[[^\]\n]+\]|\bbox-shadow\s*:\s*[^;]+;|--(?:shadow|shadow-theme)-[a-z0-9-]+\s*:\s*[^;]+;/giu;
// `dark:` utility classes and `.dark {}` rule blocks are the sanctioned dark-mode
// mechanism (see docs/design-system.md#dark-mode) and are no longer flagged. This
// pattern instead catches system-preference auto-detection, which bypasses the
// @barrelsgd/theme preferences store (the cookie-persisted theme_mode + ThemeBootScript
// path) that V1 dark mode is supposed to go through.
const darkModePattern =
  /\bprefers-color-scheme\b|\benableSystem\b|\bdefaultTheme\s*=\s*["']system["']|\bresolvedTheme\b|\bsetTheme\(\s*["']dark["']\s*\)/gu;
const themeFontOverridePattern =
  /--font-sans\s*:\s*(?!var\(--brand-font-sans)[^;]+;/gu;
const localTokenPattern =
  /^\s*(--(?:color|brand|surface|text|border|ring|font|radius|shadow|shadow-theme|gray|blue-light|success|error|warning|orange)[a-z0-9-]*)\s*:\s*([^;]+);/iu;

// Hoisted regex literals (useTopLevelRegex):
const lengthValuePattern =
  /(?:\d|px|rem|em|ch|vh|vw|vmin|vmax|%|mm|cm|in|pt|pc|calc\(|clamp\(|min\(|max\()/u;
const trailingSemicolonPattern = /;$/u;
const allowedRawSpacingPattern =
  /^(?:0|auto|0 auto|auto 0|inherit|initial|unset)$/u;
const arbitraryColorTestPattern =
  /#|rgb|hsl|oklch|oklab|lab|lch|color-mix|var\(--color-|var\(--brand-|var\(--success|var\(--error|var\(--warning/u;
const fontImportAliasPattern = /\s+as\s+/iu;
const typographyInheritPattern = /inherit|normal|1\b/u;
const lineSplitPattern = /\r?\n/u;

const showAll = process.argv.includes("--all");
const limitArg = process.argv.find((arg) => arg.startsWith("--limit="));

let detailLimit;
if (showAll) {
  detailLimit = Number.POSITIVE_INFINITY;
} else if (limitArg) {
  detailLimit = Number.parseInt(limitArg.split("=")[1] ?? "12", 10);
} else {
  detailLimit = 12;
}

function toDisplayPath(path) {
  return relative(rootDir, path).replaceAll("\\", "/");
}

function maskGeneratedBlocks(source) {
  return source.replace(generatedBlockPattern, (match) =>
    match.replace(/[^\r\n]/gu, " ")
  );
}

function maskColorComments(source, extension) {
  const pattern =
    extension === ".css" ? stylesheetCommentPattern : markupCommentPattern;
  return source.replace(pattern, (match) => match.replace(/[^\r\n]/gu, " "));
}

function compact(value) {
  const normalized = value.replace(/\s+/gu, " ").trim();
  return normalized.length > 140
    ? `${normalized.slice(0, 137).trimEnd()}...`
    : normalized;
}

function isAllowedFontValue(value) {
  const lower = value.toLowerCase();
  return (
    lower.includes("inter") ||
    lower.includes("noto sans") ||
    lower.includes("font-document") ||
    lower.includes("brand-font-sans") ||
    lower.includes("font-noto-sans") ||
    lower.includes("font-inter") ||
    lower.includes("inherit") ||
    lower.includes("ui-sans-serif") ||
    lower.includes("system-ui")
  );
}

function isTokenMappedToDesignSystem(value) {
  return (
    // --brand-*/--status-* are @barrelsgd/ui's own primitives; --gm-* is the
    // GMS brand layer. All three are legitimate token sources.
    value.includes("var(--brand-") ||
    value.includes("var(--status-") ||
    value.includes("var(--gm-") ||
    semanticTokenPattern.test(value)
  );
}

function isLikelyLengthValue(value) {
  return lengthValuePattern.test(value);
}

function isAllowedSpacingValue(value) {
  const lower = value.toLowerCase();
  const rawValue = lower.includes(":")
    ? lower
        .slice(lower.indexOf(":") + 1)
        .replace(trailingSemicolonPattern, "")
        .trim()
    : lower.trim();

  return (
    value.includes("var(--spacing") ||
    value.includes("var(--spacing") ||
    lower.includes("safe-area-inset") ||
    allowedRawSpacingPattern.test(rawValue)
  );
}

function isAllowedRadiusValue(value) {
  return (
    value.includes("var(--radius") ||
    value.includes("var(--radius") ||
    value === "0" ||
    value === "inherit"
  );
}

function isAllowedTypographyValue(value) {
  return (
    value.includes("var(--font-size-") ||
    value.includes("var(--line-height-") ||
    value.includes("var(--text-") ||
    value.includes("var(--leading-")
  );
}

function isArbitraryColorUtility(value) {
  return arbitraryColorTestPattern.test(value);
}

function isAllowedColorValue(value) {
  return isTokenMappedToDesignSystem(value);
}

async function collectFiles(dir, scanStaticSite) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (ignoredDirectories.has(entry.name)) {
      continue;
    }

    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await collectFiles(fullPath, scanStaticSite)));
      continue;
    }

    const extension = extname(entry.name);
    if (
      sourceExtensions.has(extension) ||
      (scanStaticSite &&
        barrelsExtensions.has(extension) &&
        !entry.name.endsWith(".test.mjs"))
    ) {
      files.push(fullPath);
    }
  }

  return files;
}

function createAppReport(app) {
  return {
    app,
    findings: Object.fromEntries(
      Object.keys(categoryLabels).map((category) => [category, []])
    ),
    seen: new Set(),
  };
}

function addFinding(report, category, filePath, lineNumber, value, message) {
  const normalizedValue = compact(value);
  const key = `${category}:${filePath}:${lineNumber}:${normalizedValue}:${message}`;

  if (report.seen.has(key)) {
    return;
  }

  report.seen.add(key);
  report.findings[category].push({
    filePath,
    lineNumber,
    message,
    value: normalizedValue,
  });
}

function scanColorFindings(report, filePath, lineNumber, line) {
  for (const match of line.matchAll(colorValuePattern)) {
    if (
      isAllowedColorValue(match[0]) ||
      (numericShortHexPattern.test(match[0]) &&
        !shortHexValuePrefix.test(line.slice(0, match.index)))
    ) {
      continue;
    }

    addFinding(
      report,
      "colors",
      filePath,
      lineNumber,
      match[0],
      "Use a --gm-* token, semantic token, or app alias mapped to the design system."
    );
  }

  for (const match of line.matchAll(arbitraryColorPattern)) {
    const value = match[0];
    if (isArbitraryColorUtility(value) && !isAllowedColorValue(value)) {
      addFinding(
        report,
        "colors",
        filePath,
        lineNumber,
        value,
        "Avoid arbitrary app-local color utilities unless the alias maps back to the design system."
      );
    }
  }
}

function scanFontImportFindings(report, filePath, lineNumber, line) {
  for (const match of line.matchAll(nextFontImportPattern)) {
    const imports = match[1]
      .split(",")
      .map((name) => name.trim().split(fontImportAliasPattern)[0])
      .filter(Boolean);

    for (const importedFont of imports) {
      if (!(importedFont === "Inter" || importedFont === "Noto_Sans")) {
        addFinding(
          report,
          "typography",
          filePath,
          lineNumber,
          importedFont,
          "Only Inter and Noto Sans are recognized web UI fonts. If this is an intentional per-app display/headline pairing (e.g. mbia's Manrope, signal's Source Serif 4), confirm it is documented in that app's AGENTS.md rather than undocumented drift."
        );
      }
    }
  }
}

function scanTypographyFindings(report, filePath, lineNumber, line) {
  scanFontImportFindings(report, filePath, lineNumber, line);

  for (const match of line.matchAll(fontFamilyPattern)) {
    const value = compact(match[1] ?? "");
    if (!isAllowedFontValue(value)) {
      addFinding(
        report,
        "typography",
        filePath,
        lineNumber,
        `font-family: ${value}`,
        "Map typography back to --brand-font-sans (Noto Sans by default) or a documented app-level override (e.g. Inter in gaa-admin/mbia/signal), not a raw font-family value."
      );
    }
  }

  for (const match of line.matchAll(fontTokenPattern)) {
    const value = compact(match[0]);
    if (!isAllowedFontValue(value)) {
      addFinding(
        report,
        "typography",
        filePath,
        lineNumber,
        value,
        "Local font tokens should resolve to --brand-font-sans, --brand-font-document, or a documented app-level override, not an arbitrary value."
      );
    }
  }

  for (const match of line.matchAll(typographyDeclarationPattern)) {
    const value = compact(match[0]);
    if (
      !(isAllowedTypographyValue(value) || typographyInheritPattern.test(value))
    ) {
      addFinding(
        report,
        "typography",
        filePath,
        lineNumber,
        value,
        "Consider moving repeated type scale values into shared typography tokens."
      );
    }
  }

  for (const match of line.matchAll(arbitraryTypographyPattern)) {
    const value = match[0];
    if (!(isArbitraryColorUtility(value) || value.includes("var(--gm-"))) {
      addFinding(
        report,
        "typography",
        filePath,
        lineNumber,
        value,
        "Prefer the shared type scale once shared typography tokens are finalized."
      );
    }
  }

  // Detect --font-sans overrides that bypass the shared font bridge.
  // Matches --font-sans: <anything> that does NOT resolve to var(--brand-font-sans).
  for (const match of line.matchAll(themeFontOverridePattern)) {
    addFinding(
      report,
      "typography",
      filePath,
      lineNumber,
      match[0],
      "--font-sans overrides the shared font bridge (--brand-font-sans). Document as an intentional product-layer exception or resolve to var(--brand-font-sans)."
    );
  }
}

function scanSpacingFindings(report, filePath, lineNumber, line) {
  for (const match of line.matchAll(arbitrarySpacingPattern)) {
    const value = match[0];
    if (!isArbitraryColorUtility(value)) {
      addFinding(
        report,
        "spacing",
        filePath,
        lineNumber,
        value,
        "Prefer the shared Tailwind scale or gm spacing aliases; keep fixed media exceptions intentional."
      );
    }
  }

  for (const match of line.matchAll(cssSpacingDeclarationPattern)) {
    const value = compact(match[0]);
    if (isLikelyLengthValue(value) && !isAllowedSpacingValue(value)) {
      addFinding(
        report,
        "spacing",
        filePath,
        lineNumber,
        value,
        "CSS spacing should use gm spacing tokens unless it is a fixed-format exception."
      );
    }
  }
}

function scanRadiusFindings(report, filePath, lineNumber, line) {
  for (const match of line.matchAll(arbitraryRadiusPattern)) {
    addFinding(
      report,
      "radius",
      filePath,
      lineNumber,
      match[0],
      "Prefer the Tailwind radius scale (rounded-xs/md/lg/full) or a documented value."
    );
  }

  for (const match of line.matchAll(cssRadiusDeclarationPattern)) {
    const value = compact(match[1] ?? "");
    if (!isAllowedRadiusValue(value)) {
      addFinding(
        report,
        "radius",
        filePath,
        lineNumber,
        `border-radius: ${value}`,
        "Use gm radius tokens or the shared semantic radius bridge."
      );
    }
  }
}

function scanShadowFindings(report, filePath, lineNumber, line) {
  for (const match of line.matchAll(shadowPattern)) {
    addFinding(
      report,
      "shadows",
      filePath,
      lineNumber,
      match[0],
      "Define shared shadow tokens before app-local elevation becomes permanent."
    );
  }
}

function scanDarkModeFindings(report, filePath, lineNumber, line) {
  for (const match of line.matchAll(darkModePattern)) {
    addFinding(
      report,
      "darkMode",
      filePath,
      lineNumber,
      match[0],
      "Route theme switching through @barrelsgd/theme's preferences store instead of OS-level system-preference detection."
    );
  }
}

function scanLocalTokenFindings(report, filePath, lineNumber, line) {
  const localTokenMatch = line.match(localTokenPattern);
  if (!localTokenMatch) {
    return;
  }

  const tokenName = localTokenMatch[1] ?? "";
  const tokenValue = localTokenMatch[2] ?? "";

  if (
    !(
      tokenName.startsWith("--gm-") ||
      tokenName.startsWith("--brand-") ||
      tokenName.startsWith("--status-") ||
      isTokenMappedToDesignSystem(tokenValue)
    )
  ) {
    addFinding(
      report,
      "localTokens",
      filePath,
      lineNumber,
      `${tokenName}: ${compact(tokenValue)}`,
      "Bridge app-local token names to --gm-* or semantic tokens."
    );
  }
}

function scanLine(report, filePath, lineNumber, line) {
  scanTypographyFindings(report, filePath, lineNumber, line);
  scanSpacingFindings(report, filePath, lineNumber, line);
  scanRadiusFindings(report, filePath, lineNumber, line);
  scanShadowFindings(report, filePath, lineNumber, line);
  scanDarkModeFindings(report, filePath, lineNumber, line);
  scanLocalTokenFindings(report, filePath, lineNumber, line);
}

async function scanFile(report, filePath) {
  const source = maskGeneratedBlocks(await readFile(filePath, "utf8"));
  const lines = source.split(lineSplitPattern);
  const colorLines = maskColorComments(source, extname(filePath)).split(
    lineSplitPattern
  );

  for (let index = 0; index < lines.length; index += 1) {
    scanColorFindings(report, filePath, index + 1, colorLines[index]);
    scanLine(report, filePath, index + 1, lines[index]);
  }
}

function countReportFindings(report) {
  return Object.values(report.findings).reduce(
    (sum, findings) => sum + findings.length,
    0
  );
}

function printReport(reports) {
  const total = reports.reduce(
    (sum, report) => sum + countReportFindings(report),
    0
  );

  console.log("Design-system foundation audit");
  console.log("Mode: warning only; this command exits 0.");
  console.log(
    "Web UI font: Noto Sans via --brand-font-sans; lane overrides (Inter, Manrope, Source Serif 4, Bricolage Grotesque) are documented in docs/design-system.md."
  );
  console.log("Official document font: Noto Sans via --font-document.");
  console.log("Pilot cleanup app: gms.");
  console.log("");

  if (total === 0) {
    console.log("No foundation drift found.");
    return;
  }

  console.log("Summary");
  for (const report of reports) {
    const counts = Object.entries(report.findings)
      .filter(([, findings]) => findings.length > 0)
      .map(([category, findings]) => `${category} ${findings.length}`)
      .join(", ");

    console.log(`- ${report.app.name}: ${counts || "no findings"}`);
  }

  console.log("");
  console.log(
    showAll
      ? "Findings"
      : `Findings (showing up to ${detailLimit} per category; run pnpm design-system:audit:full for every finding)`
  );

  for (const report of reports) {
    if (countReportFindings(report) === 0) {
      continue;
    }

    console.log("");
    console.log(`## ${report.app.name}`);

    if (report.app.note) {
      console.log(`Note: ${report.app.note}`);
    }

    for (const [category, findings] of Object.entries(report.findings)) {
      if (findings.length === 0) {
        continue;
      }

      console.log("");
      console.log(`${categoryLabels[category]} (${findings.length})`);

      const visibleFindings = findings.slice(0, detailLimit);
      for (const finding of visibleFindings) {
        console.log(
          `- ${toDisplayPath(finding.filePath)}:${finding.lineNumber} ${finding.value}`
        );
        console.log(`  ${finding.message}`);
      }

      if (findings.length > visibleFindings.length) {
        console.log(
          `- ... ${findings.length - visibleFindings.length} more ${categoryLabels[category].toLowerCase()} findings`
        );
      }
    }
  }

  console.log("");
  console.log(
    "Use this audit to plan cleanup. Keep pnpm design-system:check as the blocking generated-block guard."
  );
}

async function run() {
  const reports = [];

  for (const app of webApps) {
    const report = createAppReport(app);
    const appRoot = join(rootDir, app.root);
    const files = await collectFiles(appRoot, app.name === "barrels");

    for (const filePath of files) {
      await scanFile(report, filePath);
    }

    reports.push(report);
  }

  printReport(reports);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
