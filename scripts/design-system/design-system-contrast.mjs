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
const variableRefPattern = /^var\((--[a-z0-9-]+)\)$/iu;

const gmsVariablePattern = /^\s*(--gm-[a-z0-9-]+)\s*:\s*([^;]+);/gimu;

function parseVariables(source, variablePattern = gmsVariablePattern) {
  const variables = new Map();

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

const barrelsDarkRoles = [
  "background",
  "foreground",
  "muted-foreground",
  "surface",
  "border",
  "field-border",
  "action",
  "action-hover",
  "on-action",
  "link",
  "focus",
  "positive",
  "negative",
];

const barrelsRoles = [
  ...barrelsDarkRoles,
  "green",
  "on-green",
  "sun",
  "coral",
  "sky",
  "deep",
  "night",
  "paper",
  "print",
  "coral-print",
  "sky-print",
];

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
  ["on-green", "green"],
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
  /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{\s*:root:not\(\.barrels-theme\)\s*\{([^{}]*)\}\s*\}/u;
const barrelsClassPattern = /:root\.barrels-theme\.dark\s*\{([^{}]*)\}/u;
const barrelsVariablePattern = /(--[\w-]+)\s*:\s*([^;{}]+);/gu;
const cssCommentPattern = /\/\*[\s\S]*?\*\//gu;

function resolveBarrelsRoles(theme, variables) {
  const values = new Map();
  for (const role of barrelsRoles) {
    const token = `--barrels-color-${role}`;
    try {
      const value = resolveVariable(variables, token);
      const channels = parseHexColor(value);
      values.set(
        role,
        `#${channels
          .map((channel) =>
            Math.round(channel * 255)
              .toString(16)
              .padStart(2, "0")
          )
          .join("")}`
      );
    } catch (error) {
      throw new Error(`Barrels ${theme} ${token}: ${error.message}`, {
        cause: error,
      });
    }
  }
  return values;
}

function checkBarrelsTheme(theme, values) {
  let failed = false;
  for (const [
    foreground,
    background,
    minimum = minimumNormalTextContrast,
  ] of barrelsPairs) {
    const fg = values.get(foreground);
    const bg = values.get(background);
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
  const readBlock = (pattern, theme) => {
    const block = source.match(pattern)?.[1];
    if (block === undefined) {
      throw new Error(`Missing Barrels ${theme} block`);
    }
    const variables = parseVariables(block, barrelsVariablePattern);
    if (theme !== "light") {
      for (const role of barrelsDarkRoles) {
        const token = `--barrels-color-${role}`;
        if (!variables.has(token)) {
          throw new Error(`Barrels ${theme} is missing ${token}`);
        }
      }
    }
    return variables;
  };
  const base = readBlock(barrelsRootPattern, "light");
  const device = readBlock(barrelsDarkPattern, "device dark");
  const manual = readBlock(barrelsClassPattern, "class dark");
  const themes = [
    ["light", resolveBarrelsRoles("light", base)],
    [
      "device dark",
      resolveBarrelsRoles("device dark", new Map([...base, ...device])),
    ],
    [
      "class dark",
      resolveBarrelsRoles("class dark", new Map([...base, ...manual])),
    ],
  ];
  console.log("\nBarrels colour and contrast check");
  for (const [theme, values] of themes) {
    if (checkBarrelsTheme(theme, values)) {
      process.exitCode = 1;
    }
  }
  for (const role of barrelsRoles) {
    if (themes[1][1].get(role) !== themes[2][1].get(role)) {
      console.log(
        `FAIL Barrels dark palettes differ for --barrels-color-${role}`
      );
      process.exitCode = 1;
    }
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
