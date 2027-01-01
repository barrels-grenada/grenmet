#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// The GMS warning pairs live in the GMS brand package, not in shared UI:
// @barrelsgd/ui carries no client palette (transition boundary 5b).
const sourcePath = join(rootDir, "packages/gms/src/styles/foundation.css");
const minimumNormalTextContrast = 4.5;
const warningLevels = ["green", "yellow", "amber", "red", "grey"];
const hexColorPattern = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu;
const variableRefPattern = /^var\((--gm-[a-z0-9-]+)\)$/iu;

function parseVariables(source) {
  const variables = new Map();
  const variablePattern = /^\s*(--gm-[a-z0-9-]+)\s*:\s*([^;]+);/gimu;

  for (const match of source.matchAll(variablePattern)) {
    variables.set(match[1], match[2].trim());
  }

  return variables;
}

function resolveVariable(variables, tokenName, seen = new Set()) {
  if (seen.has(tokenName)) {
    throw new Error(`Circular token reference detected for ${tokenName}`);
  }

  const value = variables.get(tokenName);
  if (!value) {
    throw new Error(`Missing token ${tokenName}`);
  }

  const variableRef = value.match(variableRefPattern);
  if (variableRef?.[1]) {
    return resolveVariable(
      variables,
      variableRef[1],
      new Set(seen).add(tokenName)
    );
  }

  return value;
}

function parseHexColor(value) {
  const hex = value.trim().match(hexColorPattern)?.[1];
  if (!hex) {
    throw new Error(`Expected a hex color, received ${value}`);
  }

  const channels =
    hex.length === 3
      ? hex
          .split("")
          .map((character) => Number.parseInt(character + character, 16))
      : [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)].map((channel) =>
          Number.parseInt(channel, 16)
        );

  return channels.map((channel) => channel / 255);
}

function linearize(channel) {
  return channel <= 0.039_28
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hexColor) {
  const [red, green, blue] = parseHexColor(hexColor).map(linearize);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground, background) {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const light = Math.max(foregroundLuminance, backgroundLuminance);
  const dark = Math.min(foregroundLuminance, backgroundLuminance);
  return (light + 0.05) / (dark + 0.05);
}

// Light and explicit dark values from the shared Barrels lane decision.
const barrelsRoles = {
  background: ["#ffffff", "#0d0d0f"],
  foreground: ["#111111", "#ffffff"],
  "muted-foreground": ["#5c5c5c", "#c9c9c9"],
  surface: ["#f5f5f5", "#1a1a1d"],
  border: ["#e3e3e3", "#2e2e33"],
  "field-border": ["#767676", "#8a8a8a"],
  "mark-bar": ["#111111", "#ffffff"],
  action: ["#0a66ff", "#4d94ff"],
  "action-hover": ["#0a57d6", "#77aeff"],
  "on-action": ["#ffffff", "#0d0d0f"],
  link: ["#0a57d6", "#4d94ff"],
  focus: ["#0a66ff", "#4d94ff"],
  positive: ["#00843d", "#3ecf7a"],
  negative: ["#cc0033", "#ff6b81"],
  sun: ["#ffd02e", "#ffd02e"],
  coral: ["#ff8577", "#ff8577"],
  sky: ["#a9dcff", "#a9dcff"],
  deep: ["#0a5cf0", "#0a5cf0"],
  night: ["#101014", "#101014"],
  paper: ["#ffffff", "#ffffff"],
  print: ["#111111", "#111111"],
  "coral-print": ["#25090a", "#25090a"],
  "sky-print": ["#0b1a2b", "#0b1a2b"],
};

// Distinct pairs from apps/web/barrels/site.test.mjs, using shared role names.
const barrelsPairs = [
  ["foreground", "background"],
  ["muted-foreground", "background"],
  ["link", "background"],
  ["on-action", "action"],
  ["on-action", "action-hover"],
  ["foreground", "surface"],
  ["muted-foreground", "surface"],
  ["link", "surface"],
  ["background", "foreground"],
  ["focus", "background", 3],
  ["focus", "surface", 3],
  ["field-border", "background", 3],
  ["negative", "background", 3],
  ["positive", "background", 3],
  ["action", "background", 3],
  ["mark-bar", "background", 3],
  ["print", "sun"],
  ["coral-print", "coral"],
  ["sky-print", "sky"],
  ["paper", "deep"],
  ["paper", "night"],
  ["print", "paper"],
  ["sky-print", "paper"],
  // home.css: newsletter fields and status rules are surrounded by mist.
  ["field-border", "surface", 3],
  ["negative", "surface", 3],
  ["positive", "surface", 3],
  // style.css: .sky .bubble overrides the default ring on the sky offer.
  ["print", "sky", 3],
];

const barrelsRootPattern = /:root\s*\{([^{}]*)\}/u;
const barrelsDarkPattern =
  /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{\s*:root\s*\{([^{}]*)\}\s*\}/u;
const barrelsRolePattern = /--barrels-color-([\w-]+)\s*:\s*([^;{}]+);/gu;
const cssCommentPattern = /\/\*[\s\S]*?\*\//gu;

function checkBarrelsTheme(theme, index, block) {
  const values = new Map(
    Array.from(block.matchAll(barrelsRolePattern), ([, role, value]) => [
      role,
      value.trim().toLowerCase(),
    ])
  );
  let failed = false;
  for (const [role, expected] of Object.entries(barrelsRoles)) {
    const actual = values.get(role);
    if (actual !== expected[index]) {
      console.log(
        `FAIL Barrels ${theme} --barrels-color-${role}: expected ${expected[index]}, found ${actual ?? "missing"}`
      );
      failed = true;
    }
  }

  for (const [
    foreground,
    background,
    minimum = minimumNormalTextContrast,
  ] of barrelsPairs) {
    const fg = values.get(foreground);
    const bg = values.get(background);
    if (!(hexColorPattern.test(fg) && hexColorPattern.test(bg))) {
      continue; // The role checks already reported missing or invalid values.
    }
    const ratio = contrastRatio(fg, bg);
    const passed = ratio >= minimum;
    console.log(
      `${passed ? "PASS" : "FAIL"} Barrels ${theme} --barrels-color-${foreground} on --barrels-color-${background} = ${ratio.toFixed(2)}:1 (needs ${minimum}:1)`
    );
    failed ||= !passed;
  }
  return failed;
}

async function runBarrels() {
  const path = join(rootDir, "packages/ui/src/styles/barrels.css");
  const source = (await readFile(path, "utf8")).replace(cssCommentPattern, "");
  const dark = source.match(barrelsDarkPattern);
  const light = source
    .replace(barrelsDarkPattern, "")
    .match(barrelsRootPattern);
  console.log("\nBarrels colour and contrast check");
  const lightFailed = checkBarrelsTheme("light", 0, light?.[1] ?? "");
  const darkFailed = checkBarrelsTheme("dark", 1, dark?.[1] ?? "");
  if (lightFailed || darkFailed) {
    process.exitCode = 1;
  }
}

async function run() {
  const source = await readFile(sourcePath, "utf8");
  const variables = parseVariables(source);
  const results = [];

  for (const level of warningLevels) {
    const foregroundToken = `--gm-warning-${level}-fg`;
    const backgroundToken = `--gm-warning-${level}-bg`;
    const foreground = resolveVariable(variables, foregroundToken);
    const background = resolveVariable(variables, backgroundToken);
    const ratio = contrastRatio(foreground, background);

    results.push({
      background,
      backgroundToken,
      foreground,
      foregroundToken,
      level,
      ratio,
    });
  }

  console.log("GMS warning contrast check");
  console.log(`Minimum normal text contrast: ${minimumNormalTextContrast}:1`);
  console.log("");

  let failed = false;
  for (const result of results) {
    const passed = result.ratio >= minimumNormalTextContrast;
    failed ||= !passed;
    console.log(
      `${passed ? "PASS" : "FAIL"} ${result.level}: ${result.foregroundToken} ${result.foreground} on ${result.backgroundToken} ${result.background} = ${result.ratio.toFixed(2)}:1`
    );
  }

  if (failed) {
    process.exitCode = 1;
  }
}

run()
  .then(runBarrels)
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
