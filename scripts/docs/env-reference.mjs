#!/usr/bin/env node
// Generates docs/env-reference.md: every environment variable the FastAPI
// settings classes and the web apps' env modules read, with who reads it,
// whether it is a secret, where it is required and its default (issue #2375).
//
//   node scripts/docs/env-reference.mjs           write docs/env-reference.md
//   node scripts/docs/env-reference.mjs --check   exit 1 when it is out of date
//
// Sources, read statically (nothing is imported or built):
// - apps/api/fastapi/src: pydantic BaseSettings classes and literal os.environ
//   reads, through scripts/docs/env_settings.py (Python's own parser);
// - apps/web/<app> and apps/pwa/<app>: env.ts, src/env.ts or src/lib/env.ts,
//   the createEnv server and client schemas plus any direct process.env reads.
// scripts/guardrails/env-reference.test.mjs fails CI when the file is stale.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);
export const REFERENCE_PATH = "docs/env-reference.md";
const APP_GROUPS = [
  ["apps/web", "web"],
  ["apps/pwa", "pwa"],
];
const ENV_MODULE_PATHS = ["env.ts", "src/env.ts", "src/lib/env.ts"];
const CLOSERS = { "(": ")", "[": "]", "{": "}" };
const REGEX_PREFIX = /[(,=:[!&|?{};+\-*%<>~^]/u;
const IDENTIFIER = /^[A-Za-z_$][\w$]*/u;
const ENTRY_KEY = /^(?:([A-Za-z_$][\w$]*)|"([^"]+)"|'([^']+)')\s*:/u;
const DIRECT_READ =
  /(?:process\.env|import\.meta\.env)(?:\.([A-Z][A-Z0-9_]*)|\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\])/gu;
const WHITESPACE = /\s/u;
const REGEX_FLAG = /[a-z]/u;
const TRAILING_COMMA = /,$/u;
const BROWSER_NAME = /^(?:NEXT_PUBLIC|VITE)_/u;
const PUBLIC_KEY_NAME = /(?:PUBLIC|SITE)_KEY$/u;
const SECRET_NAME =
  /SECRET|PASSWORD|PEPPER|_TOKENS?$|_KEYS?$|DATABASE_URL$|HEARTBEAT_URL$/u;
// Default-cell words that are not values (the Python side uses the same ones).
const UNSET = "unset";
const PLAIN_DEFAULTS = new Set([UNSET, "computed", "random at each start"]);
const FALLBACK =
  /^\s*(?:\|\||\?\?)\s*("[^"\n]*"|'[^'\n]*'|-?\d+(?:\.\d+)?|true|false)/u;

// Plain code-unit order, so the output does not depend on the locale.
function compareText(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// ---------------------------------------------------------------- scanning --

function endOfString(text, start) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length && text[i] !== quote) {
    i += text[i] === "\\" ? 2 : 1;
  }
  return i + 1;
}

function endOfTemplate(text, start) {
  let i = start + 1;
  while (i < text.length && text[i] !== "`") {
    if (text[i] === "\\") {
      i += 2;
    } else if (text.startsWith("${", i)) {
      i = matchingClose(text, i + 1) + 1;
    } else {
      i += 1;
    }
  }
  return i + 1;
}

function endOfRegex(text, start) {
  let i = start + 1;
  let inClass = false;
  while (i < text.length) {
    const char = text[i];
    if (char === "\\") {
      i += 2;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) break;
    i += 1;
  }
  i += 1;
  while (i < text.length && REGEX_FLAG.test(text[i])) i += 1;
  return i;
}

/** Index just past the comment starting at `i`, or -1 when none starts there. */
function endOfComment(text, i) {
  if (text[i] !== "/") return -1;
  if (text[i + 1] === "/") {
    const end = text.indexOf("\n", i);
    return end === -1 ? text.length : end;
  }
  if (text[i + 1] === "*") {
    const end = text.indexOf("*/", i + 2);
    return end === -1 ? text.length : end + 2;
  }
  return -1;
}

/** Index just past the string, template or regex at `i`, or -1. */
function endOfLiteral(text, i, previous) {
  const char = text[i];
  if (char === '"' || char === "'") return endOfString(text, i);
  if (char === "`") return endOfTemplate(text, i);
  if (char === "/" && (previous === "" || REGEX_PREFIX.test(previous))) {
    return endOfRegex(text, i);
  }
  return -1;
}

/**
 * Calls `visit(index, char)` for every character that is code: strings,
 * template literals, comments and regular expressions are skipped whole.
 * `visit` returns true to stop. Returns the index it stopped at, or -1.
 */
export function scanCode(text, start, visit) {
  let previous = "";
  let i = start;
  while (i < text.length) {
    const commentEnd = endOfComment(text, i);
    if (commentEnd !== -1) {
      i = commentEnd;
      continue;
    }
    const char = text[i];
    if (visit(i, char)) return i;
    const literalEnd = endOfLiteral(text, i, previous);
    if (literalEnd === -1) {
      if (!WHITESPACE.test(char)) previous = char;
      i += 1;
    } else {
      previous = char;
      i = literalEnd;
    }
  }
  return -1;
}

/** Index of the bracket that closes the one at `open`. */
export function matchingClose(text, open) {
  let depth = 0;
  const end = scanCode(text, open, (_index, char) => {
    if (char in CLOSERS) depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth -= 1;
    return depth === 0;
  });
  if (end === -1) throw new Error(`Unbalanced '${text[open]}' at ${open}`);
  return end;
}

/** First code index at or after `start` where `needle` begins, or -1. */
function findCode(text, needle, start = 0) {
  return scanCode(text, start, (index) => text.startsWith(needle, index));
}

/** `{ key, value }` for each top-level entry of the object literal at `open`. */
export function objectEntries(text, open) {
  const close = matchingClose(text, open);
  const entries = [];
  let depth = 0;
  let entryStart = -1;
  const finish = (end) => {
    if (entryStart === -1) return;
    const body = text.slice(entryStart, end).trim();
    const match = ENTRY_KEY.exec(body);
    if (!match)
      throw new Error(`Unsupported object entry: ${body.slice(0, 60)}`);
    entries.push({
      key: match[1] ?? match[2] ?? match[3],
      value: body
        .slice(match[0].length)
        .trim()
        .replace(TRAILING_COMMA, "")
        .trim(),
    });
    entryStart = -1;
  };
  scanCode(text, open + 1, (index, char) => {
    if (index >= close) return true;
    if (char in CLOSERS) depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth -= 1;
    if (depth === 0 && char === ",") {
      finish(index);
      return false;
    }
    if (entryStart === -1 && !WHITESPACE.test(char)) entryStart = index;
    return false;
  });
  finish(close);
  return entries;
}

// ----------------------------------------------------------- web modules --

function codeIncludes(text, needle) {
  return findCode(text, needle) !== -1;
}

/** The argument of the first `.default(...)` call in a schema, as written. */
function defaultArgument(expression) {
  const at = findCode(expression, ".default(");
  if (at === -1) return null;
  const open = at + ".default".length;
  return expression.slice(open + 1, matchingClose(expression, open)).trim();
}

function acceptsUnset(expression) {
  return (
    codeIncludes(expression, ".optional(") ||
    codeIncludes(expression, ".default(") ||
    codeIncludes(expression, ".catch(")
  );
}

export function resolveImport(modulePath, appDirectory, specifier) {
  let base;
  if (specifier.startsWith("@/")) {
    base = join(appDirectory, "src", specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = join(dirname(modulePath), specifier);
  } else {
    return null;
  }
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** The expression a schema identifier stands for: same file or a local import. */
function identifierExpression(name, modulePath, appDirectory, source) {
  const declaration = new RegExp(
    `(?:^|\\n)\\s*(?:export\\s+)?const\\s+${name}\\b[^=]*=`,
    "u"
  );
  const local = declaration.exec(source);
  if (local) {
    const start = local.index + local[0].length;
    const end = findCode(source, ";", start);
    return source.slice(start, end === -1 ? source.length : end).trim();
  }
  const imported = new RegExp(
    `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*["']([^"']+)["']`,
    "u"
  ).exec(source);
  const target =
    imported && resolveImport(modulePath, appDirectory, imported[1]);
  if (!target) {
    throw new Error(`${modulePath}: cannot find the schema '${name}'`);
  }
  return identifierExpression(
    name,
    target,
    appDirectory,
    readFileSync(target, "utf8")
  );
}

/** Required and default for one createEnv schema expression. */
export function schemaFacts(expression, resolve = () => null) {
  let current = expression;
  for (let depth = 0; depth < 3; depth += 1) {
    if (acceptsUnset(current)) {
      return { required: false, default: defaultArgument(current) ?? UNSET };
    }
    const root = IDENTIFIER.exec(current)?.[0];
    if (!root || root === "z") break;
    const resolved = resolve(root);
    if (!resolved) break;
    current = resolved;
  }
  return { required: true, default: null };
}

/**
 * Everything one env module reads: `server` and `client` createEnv entries and
 * direct `process.env` / `import.meta.env` reads outside them.
 */
export function parseEnvModule(source, resolve = () => null) {
  const reads = [];
  const schemaNames = new Set();
  const call = findCode(source, "createEnv(");
  if (call !== -1) {
    const open = findCode(source, "{", call);
    for (const entry of objectEntries(source, open)) {
      if (entry.key !== "server" && entry.key !== "client") continue;
      const objectOpen = findCode(entry.value, "{");
      for (const field of objectEntries(entry.value, objectOpen)) {
        schemaNames.add(field.key);
        reads.push({
          name: field.key,
          side: entry.key,
          ...schemaFacts(field.value, resolve),
        });
      }
    }
  }
  // Reads inside comments and strings do not count.
  const readStarts = new Set();
  scanCode(source, 0, (index) => {
    if (
      source.startsWith("process.env", index) ||
      source.startsWith("import.meta.env", index)
    ) {
      readStarts.add(index);
    }
    return false;
  });
  const direct = new Map();
  for (const match of source.matchAll(DIRECT_READ)) {
    const name = match[1] ?? match[2];
    if (schemaNames.has(name) || direct.has(name)) continue;
    if (!readStarts.has(match.index)) continue;
    const fallback = FALLBACK.exec(source.slice(match.index + match[0].length));
    direct.set(name, fallback ? fallback[1].replaceAll("'", '"') : UNSET);
  }
  for (const [name, fallback] of direct) {
    reads.push({
      name,
      side: "direct",
      required: false,
      default: fallback,
    });
  }
  return { usesCreateEnv: call !== -1, reads };
}

/** Env module paths (repository-relative) of one app, re-export stubs included. */
export function envModules(root, appDirectory) {
  return ENV_MODULE_PATHS.map((path) => join(appDirectory, path)).filter(
    (path) => existsSync(join(root, path))
  );
}

function collectWeb(root) {
  const rows = [];
  for (const [directory, group] of APP_GROUPS) {
    const appsRoot = join(root, directory);
    if (!existsSync(appsRoot)) continue;
    const apps = readdirSync(appsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(compareText);
    for (const app of apps) {
      const appDirectory = join(directory, app);
      for (const modulePath of envModules(root, appDirectory)) {
        const absolute = join(root, modulePath);
        const source = readFileSync(absolute, "utf8");
        const resolve = (name) =>
          identifierExpression(
            name,
            absolute,
            join(root, appDirectory),
            source
          );
        const parsed = parseEnvModule(source, resolve);
        for (const read of parsed.reads) {
          const handWritten = !parsed.usesCreateEnv;
          rows.push({
            name: read.name,
            group,
            reader: app,
            source: modulePath,
            secret: read.side !== "client" && isSecretName(read.name),
            required: read.required,
            default: handWritten ? `see ${modulePath}` : read.default,
          });
        }
      }
    }
  }
  return rows;
}

// ------------------------------------------------------------ API settings --

function collectApi(root) {
  const output = execFileSync(
    "python3",
    ["-I", join(REPO_ROOT, "scripts/docs/env_settings.py"), root],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
  );
  const data = JSON.parse(output);
  return {
    rows: data.settings.map((row) => ({
      name: row.name,
      group: "api",
      reader: row.reader,
      source: row.source,
      secret: row.secret_type || isSecretName(row.name),
      required: row.required,
      default: row.default,
    })),
    startupRequired: new Set(data.startup_required),
    deployRequired: new Set(data.deploy_required),
  };
}

// ----------------------------------------------------------------- output --

/**
 * Name-based secret rule, applied with the settings type (SecretStr) for the
 * API and the schema side for web apps (client values reach the browser).
 */
export function isSecretName(name) {
  if (BROWSER_NAME.test(name)) return false;
  if (PUBLIC_KEY_NAME.test(name)) return false;
  return SECRET_NAME.test(name);
}

/** Every row from both sources, plus the API start and deploy requirement lists. */
export function collectEnvironment(root = REPO_ROOT) {
  const api = collectApi(root);
  return {
    rows: [...api.rows, ...collectWeb(root)],
    startupRequired: api.startupRequired,
    deployRequired: api.deployRequired,
  };
}

function code(value) {
  if (PLAIN_DEFAULTS.has(value)) return value;
  if (value.startsWith("see ")) return `see ${code(value.slice(4))}`;
  const escaped = value.replaceAll("|", "\\|");
  return escaped.includes("`") ? `\`\` ${escaped} \`\`` : `\`${escaped}\``;
}

function readersCell(readers) {
  const groups = new Map();
  for (const row of readers) {
    const list = groups.get(row.group) ?? new Set();
    list.add(row.reader);
    groups.set(row.group, list);
  }
  return ["api", "web", "pwa"]
    .filter((group) => groups.has(group))
    .map(
      (group) =>
        `${group}: ${[...groups.get(group)].sort(compareText).join(", ")}`
    )
    .join("; ");
}

function requiredCell(name, readers, environment) {
  const parts = [];
  const always = readers.filter((row) => row.required);
  for (const group of ["api", "web", "pwa"]) {
    const apps = [
      ...new Set(
        always.filter((row) => row.group === group).map((row) => row.reader)
      ),
    ];
    if (apps.length > 0) {
      parts.push(`always (${group}: ${apps.sort(compareText).join(", ")})`);
    }
  }
  if (environment.startupRequired.has(name))
    parts.push("outside local (API start)");
  if (environment.deployRequired.has(name))
    parts.push("deploy (render-env.py)");
  return parts.length > 0 ? parts.join("; ") : "no";
}

function defaultCell(readers) {
  if (readers.some((row) => row.secret)) return "hidden (secret)";
  const withDefault = readers.filter((row) => row.default !== null);
  const values = [...new Set(withDefault.map((row) => row.default))];
  if (values.length === 0) return "—";
  if (values.length === 1) return code(values[0]);
  return values
    .map((value) => {
      const who = withDefault
        .filter((row) => row.default === value)
        .map((row) => `${row.group} ${row.reader}`);
      return `${[...new Set(who)].sort(compareText).join(", ")}: ${code(value)}`;
    })
    .join("; ");
}

const HEADER = ["Name", "Read by", "Secret", "Required", "Default"];

// Pad every column to its widest cell, as Biome's Markdown formatter does, so
// the rendered file is already formatted and `biome check` passes on it.
function table(rows) {
  const width = (text) => [...text].length;
  const widths = HEADER.map((_, column) =>
    Math.max(
      3,
      ...[HEADER, ...rows].map((cellsOfRow) => width(cellsOfRow[column]))
    )
  );
  const line = (cellsOfRow) =>
    `| ${cellsOfRow
      .map((cell, column) => cell + " ".repeat(widths[column] - width(cell)))
      .join(" | ")} |`;
  return [
    line(HEADER),
    `| ${widths.map((columnWidth) => "-".repeat(columnWidth)).join(" | ")} |`,
    ...rows.map(line),
  ];
}

/** The whole docs/env-reference.md text. */
export function renderEnvReference(environment) {
  const byName = new Map();
  for (const row of environment.rows) {
    const list = byName.get(row.name) ?? [];
    list.push(row);
    byName.set(row.name, list);
  }
  const names = [...byName.keys()].sort(compareText);
  const lines = [
    "# Environment variable reference",
    "",
    "<!-- Generated by scripts/docs/env-reference.mjs; do not edit by hand. -->",
    "",
    "**Status:** Active reference (generated)  ",
    "**Owner:** Barrels Grenada engineering  ",
    "**Last updated:** at each regeneration; see the file's git history",
    "",
    "Generated from the code: the pydantic settings classes and literal `os.environ` reads in",
    "`apps/api/fastapi/src`, and the env modules (`env.ts`, `src/env.ts`, `src/lib/env.ts`) of",
    "every app under `apps/web` and `apps/pwa`. Regenerate it after changing a setting:",
    "`node scripts/docs/env-reference.mjs`. `scripts/guardrails/env-reference.test.mjs` fails",
    "CI when it is out of date. What each variable does, and the deploy-only inputs, are in",
    "[env.md](env.md).",
    "",
    "- **Read by**: `api` lists the settings module (`settings` is `src/config.py`); `web` and",
    "  `pwa` list the app.",
    "- **Secret**: a `SecretStr` setting, or a name with `SECRET`, `PASSWORD`, `PEPPER`, a",
    "  `_TOKEN` or `_KEY` ending, a database or heartbeat URL. Browser (`NEXT_PUBLIC_`, `VITE_`)",
    "  values never are.",
    "- **Required**: `always` has no default in that reader; `outside local (API start)` is",
    "  checked when the API starts in staging or production; `deploy (render-env.py)` is in",
    "  its `REQUIRED_SECRETS`, so the deploy stops without it.",
    "- **Default**: the value used when unset (`unset` means none; `computed` is worked out in",
    "  code). Readers that disagree are listed separately.",
    "",
    `${names.length} variables.`,
    "",
  ];
  const rows = names.map((name) => {
    const readers = byName.get(name);
    const secret = readers.some((row) => row.secret) ? "yes" : "no";
    return [
      `\`${name}\``,
      readersCell(readers),
      secret,
      requiredCell(name, readers, environment),
      defaultCell(readers),
    ];
  });
  lines.push(...table(rows));
  return `${lines.join("\n")}\n`;
}

function main(argv) {
  const check = argv.includes("--check");
  const target = join(REPO_ROOT, REFERENCE_PATH);
  const expected = renderEnvReference(collectEnvironment(REPO_ROOT));
  if (check) {
    const current = existsSync(target) ? readFileSync(target, "utf8") : "";
    if (current !== expected) {
      console.error(
        `${REFERENCE_PATH} is out of date. Run: node scripts/docs/env-reference.mjs`
      );
      return 1;
    }
    console.log(`${REFERENCE_PATH} is current.`);
    return 0;
  }
  writeFileSync(target, expected);
  console.log(`Wrote ${relative(process.cwd(), target) || REFERENCE_PATH}.`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
