import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// #3426: anyone with Actions write can dispatch a workflow, so a free-text
// workflow_dispatch input must never reach a shell, docker or a URL unchecked.
// Every input is a `choice` or a `boolean`, or a string that is on the list below
// with the check that rejects a bad value (the pattern must exist in that file).
const ROOT = new URL("../../", import.meta.url);
const WORKFLOWS = new URL(".github/workflows/", ROOT);
const PINNED_DIGEST = /@sha256:[0-9a-f]{64}$/u;
const YAML_FILE = /\.ya?ml$/u;
const NEWLINE = /\r?\n/u;
const OPENS_VALUE = /[:-]$/u;
const WHITESPACE = /\s/u;

// Drops a trailing ` # comment`, but never text inside a quoted value: a quote
// opens only where a value starts (after `:` or `-`), and `#` ends the line only
// outside quotes and after whitespace.
export function stripComment(line) {
  let quote = "";
  let last = "";
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quote) {
      if (char === "\\" && quote === '"') {
        i += 1;
      } else if (char === quote) {
        quote = "";
      }
    } else if (
      (char === '"' || char === "'") &&
      (last === "" || OPENS_VALUE.test(last))
    ) {
      quote = char;
    } else if (char === "#" && i > 0 && WHITESPACE.test(line[i - 1])) {
      return line.slice(0, i).trimEnd();
    }
    if (!WHITESPACE.test(char)) {
      last = char;
    }
  }
  return line;
}
const LOOSE_INPUTS_KEY = /^ {4}inputs:\s*$/u;
const INPUT_NAME = /^ {6}([\w-]+):\s*$/u;
const INPUT_TYPE = /^ {8}type:\s*(\S+)\s*$/u;
const INDENT = /^( *)\S/u;
const NONE_PARSED = /none were parsed|unrecognised/u;
const QUOTES = /^["']|["']$/gu;

const VALIDATED_STRINGS = {
  "deploy.yml:image_tag": [
    "scripts/production/validate-ref.sh",
    /"\$INPUT_TAG" == "sha-\$GITHUB_SHA"/u,
  ],
  "deploy.yml:image_digests": [
    "scripts/ci/promote-images.mjs",
    /DIGEST\.test/u,
  ],
  "deploy.yml:backup_gate_override": [
    "scripts/production/core.sh",
    /DEPLOY_BACKUP_GATE_OVERRIDE:-\}" \| tr -d '\\r\\n' \| cut -c1-200/u,
  ],
  "deploy.yml:expected_current_sha": [
    "scripts/production/core.sh",
    /EXPECTED_CURRENT_SHA" =~ \^\[0-9a-f\]\{40\}\$/u,
  ],
  "dev-images.yml:sha": [
    ".github/workflows/dev-images.yml",
    /INPUT_SHA" =~ \^\[0-9a-f\]\{40\}\$/u,
  ],
  "staging-smoke.yml:sha": [
    ".github/workflows/staging-smoke.yml",
    /grep -Eq '\^\[0-9a-f\]\{40\}\$'/u,
  ],
  "staging-promotion-check.yml:now": [
    "scripts/ops/staging-promotion-check.mjs",
    /!\(ISO_TIME\.test\(now\) && Number\.isFinite\(time\)\)/u,
  ],
  "draft-release.yml:tag": [
    ".github/workflows/draft-release.yml",
    /next-release-tag\.mjs --validate "\$TAG_OVERRIDE"/u,
  ],
  "restore-drill.yml:ref": [
    ".github/workflows/restore-drill.yml",
    /\[\[ "\$ref" =~ \^v\[0-9\]\+/u,
  ],
  // A plain branch that exists on origin; its plan may add no new source repository.
  "mirror-base-images.yml:extra_ref": [
    ".github/workflows/mirror-base-images.yml",
    /extra_ref must be a plain branch name/u,
  ],
  // Passed by environment variable to a script that refuses it when opening a test.
  "monitoring-provider.yml:incident_id": [
    "scripts/monitoring/alert_test.py",
    /Opening a test cannot take an incident ID/u,
  ],
  "postgres-major-upgrade.yml:confirm": [
    "scripts/production/postgres-major-upgrade.sh",
    /\[\[ "\$confirm" == "\$environment" \]\]/u,
  ],
};

// Any spelling of the key other than the plain block one: quoted, a space before
// the colon, or flow style under `on:`.
const ODD_DISPATCH =
  /^\s*(?:-\s*)?(?:["']workflow_dispatch["']\s*:|workflow_dispatch\s+:)/u;
const FLOW_ON = /^["']?on["']?\s*:\s*[{[].*workflow_dispatch.*\{/u;
const VALUE_QUOTE = /^[^:]+:\s*(["'])/u;
const SPELLING = /spelling/u;
const NEVER_CLOSED = /never closed/u;
const UNSUPPORTED_VALUE = /unsupported input value/u;
const UNSUPPORTED_RUN = /unsupported run/u;
const DISPATCH_ANY = /^( *)workflow_dispatch:(.*)$/u;
const PROPERTY = /^ {8}[\w-]+:(\s.*)?$/u;
const EMPTY_VALUE = /^\s*(\{\s*\}|null|~)?\s*$/u;
const PROPERTY_VALUE = /^ {8}[\w-]+:\s*(.*)$/u;
// The only value shapes an input property may take: empty, a block scalar
// indicator, a quoted scalar (read by openQuoteOf), a one-line flow list, or
// plain text that starts with a letter or digit. Tags (`!!str`), anchors (`&a`)
// and aliases would let a crafted value hide later lines from this reader.
const FLOW_STRING = /"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/gu;
const STRAY_QUOTE = /["']/u;
const SAFE_VALUE = /^(?:|[|>][+-]?\d?|["'].*|\[.*\]|[A-Za-z0-9].*)$/u;

// Index of the quote that closes a quoted scalar whose opening quote is already
// consumed, or -1 when the text ends first. Double quotes take `\\"` escapes,
// single quotes take `''`.
export function closingQuote(text, quote) {
  for (let i = 0; i < text.length; i += 1) {
    if (quote === '"' && text[i] === "\\") {
      i += 1;
    } else if (text[i] === quote) {
      if (quote === "'" && text[i + 1] === "'") {
        i += 1;
      } else {
        return i;
      }
    }
  }
  return -1;
}

// The quote still open at the end of the line for a quoted value, else "".
function openQuoteOf(line) {
  const match = VALUE_QUOTE.exec(line);
  if (!match) {
    return "";
  }
  const rest = line.slice(match[0].length);
  return closingQuote(rest, match[1]) === -1 ? match[1] : "";
}

// Reads the inputs of the first workflow_dispatch block and throws on anything it
// does not understand, so a workflow cannot hide an input from the guardrail with
// flow style, other indentation or quoted names.
export function dispatchInputs(source) {
  const rawLines = source.split(NEWLINE);
  const isCode = (line) =>
    line.trim() !== "" && !line.trimStart().startsWith("#");
  const lines = rawLines.map(stripComment).filter(isCode);
  for (const line of lines) {
    if (ODD_DISPATCH.test(line) || FLOW_ON.test(line)) {
      assert.fail(`unsupported workflow_dispatch spelling: ${line.trim()}`);
    }
  }
  const start = rawLines.findIndex((raw) =>
    DISPATCH_ANY.test(stripComment(raw))
  );
  if (start === -1) {
    return [];
  }
  const [, lead, rest] = DISPATCH_ANY.exec(stripComment(rawLines[start]));
  assert.equal(lead.length, 2, "workflow_dispatch must be indented 2 spaces");
  if (!EMPTY_VALUE.test(rest)) {
    assert.fail(`workflow_dispatch must use block style, got: ${rest.trim()}`);
  }
  const inputs = [];
  let inInputs = false;
  let openQuote = "";
  for (const raw of rawLines.slice(start + 1)) {
    if (openQuote) {
      // Inside a quoted multi-line value: its raw text (comment-looking parts
      // included) is not YAML structure, so read it before any comment strip.
      if (closingQuote(raw, openQuote) !== -1) {
        openQuote = "";
      }
      continue;
    }
    const line = stripComment(raw);
    if (!isCode(line)) {
      continue;
    }
    const indent = INDENT.exec(line)?.[1].length ?? 0;
    if (indent <= 2) {
      break;
    }
    if (indent === 4) {
      assert.match(line, LOOSE_INPUTS_KEY, `unrecognised line: ${line}`);
      inInputs = true;
      continue;
    }
    assert.ok(inInputs, `unrecognised line: ${line}`);
    if (indent === 6) {
      const name = INPUT_NAME.exec(line)?.[1];
      assert.ok(name, `unrecognised input line: ${line}`);
      inputs.push({ name, type: "string" });
    } else if (indent === 8) {
      assert.match(line, PROPERTY, `unrecognised input property: ${line}`);
      const value = (PROPERTY_VALUE.exec(line)?.[1] ?? "").trim();
      assert.match(value, SAFE_VALUE, `unsupported input value: ${line}`);
      if (value.startsWith("[")) {
        assert.doesNotMatch(
          value.replaceAll(FLOW_STRING, ""),
          STRAY_QUOTE,
          `unsupported input value: ${line}`
        );
      }
      openQuote = openQuoteOf(line);
      const type = INPUT_TYPE.exec(line)?.[1];
      if (type) {
        inputs.at(-1).type = type.replace(QUOTES, "");
      }
    } else {
      assert.ok(indent >= 10, `unexpected indentation: ${line}`);
    }
  }
  assert.equal(openQuote, "", "a quoted value is never closed");
  assert.ok(
    !inInputs || inputs.length > 0,
    "workflow_dispatch declares inputs but none were parsed"
  );
  return inputs;
}

const files = readdirSync(WORKFLOWS).filter((name) => YAML_FILE.test(name));

test("the scan finds the dispatch inputs it is meant to police", () => {
  const all = files.flatMap((file) =>
    dispatchInputs(readFileSync(new URL(file, WORKFLOWS), "utf8"))
  );
  assert.ok(all.length > 20, `only ${all.length} inputs found`);
  assert.ok(all.some(({ type }) => type === "choice"));
  assert.ok(all.some(({ type }) => type === "boolean"));
});

test("every workflow_dispatch input is a choice, a boolean or a listed validated string", () => {
  const seen = new Set();
  for (const file of files) {
    for (const { name, type } of dispatchInputs(
      readFileSync(new URL(file, WORKFLOWS), "utf8")
    )) {
      if (type === "choice" || type === "boolean") {
        continue;
      }
      const key = `${file}:${name}`;
      seen.add(key);
      const entry = VALIDATED_STRINGS[key];
      assert.ok(
        entry,
        `${key} is a free-text dispatch input; make it a choice or boolean, or validate it and list it here`
      );
      const [path, pattern] = entry;
      assert.match(
        readFileSync(new URL(path, ROOT), "utf8"),
        pattern,
        `${key}: the validation in ${path} is gone`
      );
    }
  }
  for (const key of Object.keys(VALIDATED_STRINGS)) {
    assert.ok(seen.has(key), `${key} is listed but no longer a string input`);
  }
});

test("restore-drill postgres_image is a choice of the pinned digests the script allows", () => {
  const workflow = readFileSync(
    new URL("restore-drill.yml", WORKFLOWS),
    "utf8"
  );
  const script = readFileSync(
    new URL("scripts/production/restore-drill.py", ROOT),
    "utf8"
  );
  const image = dispatchInputs(workflow).find(
    (i) => i.name === "postgres_image"
  );
  assert.equal(image?.type, "choice");
  const options = workflow
    .split("postgres_image:")[1]
    .split("api_check:")[0]
    .match(/^ {10}- "(.+)"$/gmu)
    .map((line) => line.replace(/^ +- "|"$/gu, ""));
  assert.ok(options.length >= 1);
  for (const option of options) {
    assert.match(option, PINNED_DIGEST, option);
    assert.ok(
      script.includes(`"${option}"`),
      `${option} is not in the script allowlist`
    );
  }
});

test("the parser reads comments, CRLF and trailing comments on input names", () => {
  const source = [
    "on:",
    "  workflow_dispatch: # manual",
    "    # a comment line",
    "    inputs:",
    "      free: # note",
    "        description: x",
    "      pick: # note",
    "        type: choice # kind",
    "      flag:",
    "        type: boolean",
    "  push:",
    "    inputs:",
    "      other:",
    "",
  ].join("\r\n");
  assert.deepEqual(dispatchInputs(source), [
    { name: "free", type: "string" },
    { name: "pick", type: "choice" },
    { name: "flag", type: "boolean" },
  ]);
});

test("the parser fails when inputs are declared but none parse", () => {
  assert.throws(
    () =>
      dispatchInputs(
        "on:\n  workflow_dispatch:\n    inputs:\n      'quoted': {}\n"
      ),
    NONE_PARSED
  );
  assert.throws(
    () => dispatchInputs("on:\n  workflow_dispatch:\n    inputs:\n"),
    NONE_PARSED
  );
  assert.deepEqual(dispatchInputs("on:\n  workflow_dispatch:\n"), []);
});

test("the parser throws on flow style, other indentation and quoted names", () => {
  const cases = [
    "on:\n  workflow_dispatch: { inputs: { a: { type: string } } }\n",
    "on:\n    workflow_dispatch:\n      inputs:\n        a:\n          type: string\n",
    "on:\n  workflow_dispatch:\n      inputs:\n        a:\n          type: string\n",
    'on:\n  workflow_dispatch:\n    inputs:\n      "a":\n        type: string\n',
    "on:\n  workflow_dispatch:\n    inputs:\n      a: { type: string }\n",
    "on:\n  workflow_dispatch:\n    inputs: { a: { type: string } }\n",
    "on:\n  workflow_dispatch:\n    inputs:\n      a:\n         type: string\n",
  ];
  for (const source of cases) {
    assert.throws(() => dispatchInputs(source), source);
  }
  assert.deepEqual(dispatchInputs("on:\n  workflow_dispatch: {}\n"), []);
});

test("the parser refuses other spellings of the key and skips quoted multi-line text", () => {
  for (const key of [
    '  "workflow_dispatch":',
    "  'workflow_dispatch':",
    "  workflow_dispatch :",
  ]) {
    assert.throws(
      () =>
        dispatchInputs(
          `on:\n${key}\n    inputs:\n      a:\n        type: string\n`
        ),
      SPELLING
    );
  }
  assert.throws(
    () => dispatchInputs("on: { workflow_dispatch: { inputs: { a: {} } } }\n"),
    SPELLING
  );
  const quoted = [
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      a:",
    '        description: "first line',
    "        type: choice",
    '        end"',
    "        type: boolean",
    "",
  ].join("\n");
  assert.deepEqual(dispatchInputs(quoted), [{ name: "a", type: "boolean" }]);
  const hashInContinuation = [
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      a:",
    '        description: "first line',
    '          see issue #12"',
    "      b:",
    '        description: "only one line"',
    "",
  ].join("\n");
  assert.deepEqual(
    dispatchInputs(hashInContinuation).map((input) => input.name),
    ["a", "b"]
  );
});

test("a hash inside a quoted value is not a comment", () => {
  const source = [
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      a:",
    "        type: boolean",
    "        description: 'see issue #12'",
    '        default: "x # y" # real comment',
    "      b:",
    "        type: string",
    "",
  ].join("\n");
  assert.deepEqual(dispatchInputs(source), [
    { name: "a", type: "boolean" },
    { name: "b", type: "string" },
  ]);
  assert.equal(stripComment("k: 'a #b' # c"), "k: 'a #b'");
  assert.equal(stripComment("k: v # c"), "k: v");
  assert.equal(stripComment("k: don't # c"), "k: don't");
  const open = [
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      a:",
    "        description: 'never closed",
    "",
  ].join("\n");
  assert.throws(() => dispatchInputs(open), NEVER_CLOSED);
});

test("escaped and doubled quotes do not close or open a quoted value", () => {
  const wrap = (...inputLines) =>
    [
      "on:",
      "  workflow_dispatch:",
      "    inputs:",
      "      a:",
      ...inputLines,
      "",
    ].join("\n");
  // An escaped quote on the opening line stays inside the scalar.
  const escaped = wrap(
    '        description: "say \\"hi\\" and',
    "        type: choice",
    '          more"',
    "        type: boolean"
  );
  assert.deepEqual(dispatchInputs(escaped), [{ name: "a", type: "boolean" }]);
  // A one-line scalar with escapes is complete, so the next key is a key.
  const oneLine = wrap(
    '        description: "say \\"hi\\""',
    "        type: boolean"
  );
  assert.deepEqual(dispatchInputs(oneLine), [{ name: "a", type: "boolean" }]);
  // `''` inside single quotes is an escape, not a close.
  const doubled = wrap(
    "        description: 'it''s open",
    "        type: choice",
    "          still'",
    "        type: boolean"
  );
  assert.deepEqual(dispatchInputs(doubled), [{ name: "a", type: "boolean" }]);
  const doubledOneLine = wrap(
    "        description: 'it''s done'",
    "        type: boolean"
  );
  assert.deepEqual(dispatchInputs(doubledOneLine), [
    { name: "a", type: "boolean" },
  ]);
  // An escaped quote never closes a multi-line scalar that stays open.
  const neverClosed = wrap('        description: "a \\" b');
  assert.throws(() => dispatchInputs(neverClosed), NEVER_CLOSED);
  assert.equal(closingQuote('x\\"y"', '"'), 4);
  assert.equal(closingQuote("it''s'", "'"), 5);
  assert.equal(stripComment('k: "a \\" # b" # c'), 'k: "a \\" # b"');
});

// Inputs reach scripts through env: only, never inside a run: block, where an
// expression is substituted into the shell text before it runs.
const RUN_LINE = /^(\s*)(?:-\s+)?run:\s*(.*)$/u;
// A run key spelled any other way (quoted, spaced, or inside a flow mapping) is
// not read by the scan, so it is refused outright.
const ODD_RUN =
  /(?:^|[{,])\s*(?:-\s+)?(?:["']run["']\s*:|run\s+:)|[{,]\s*run\s*:/u;
// Actions ignores case in context names, so `Inputs.x` counts too.
const INPUT_EXPRESSION =
  /\$\{\{(?:(?!\}\}).)*?\b(?:github\.event\.inputs|inputs)\b|github\.event\.inputs/isu;

export function runBlocks(source) {
  const lines = source.split(NEWLINE);
  const blocks = [];
  for (const [index, line] of lines.entries()) {
    const code = line.trimStart().startsWith("#") ? "" : line;
    if (ODD_RUN.test(code)) {
      assert.fail(`unsupported run: spelling: ${line.trim()}`);
    }
    const match = RUN_LINE.exec(code);
    if (!match) {
      continue;
    }
    const indent = match[1].length + (code.trimStart().startsWith("-") ? 2 : 0);
    // The value and every more-indented line after it: block scalars, plain or
    // quoted multi-line values and a value on the next line.
    const body = [match[2]];
    for (const next of lines.slice(index + 1)) {
      const nextIndent = INDENT.exec(next)?.[1].length ?? 0;
      if (next.trim() !== "" && nextIndent <= indent) {
        break;
      }
      body.push(next);
    }
    blocks.push(body.join("\n"));
  }
  return blocks;
}

test("the parser refuses tags, anchors and open flow lists in input values", () => {
  const shapes = [
    'description: !!str "first',
    'description: &d "first',
    'options: ["first',
    'options: ["a", "b]',
  ];
  for (const shape of shapes) {
    const source = [
      "on:",
      "  workflow_dispatch:",
      "    inputs:",
      "      a:",
      `        ${shape}`,
      "        type: choice",
      '        end: x"',
      "",
    ].join("\n");
    assert.throws(() => dispatchInputs(source), UNSUPPORTED_VALUE, shape);
  }
  const fine = [
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      a:",
    '        options: ["a", "b"]',
    "        description: Plain words",
    "        required: true",
    "        type: choice",
    "",
  ].join("\n");
  assert.deepEqual(dispatchInputs(fine), [{ name: "a", type: "choice" }]);
});

test("no run: block interpolates an inputs expression", () => {
  const sources = files.map((file) => [
    file,
    readFileSync(new URL(file, WORKFLOWS), "utf8"),
  ]);
  assert.ok(sources.length >= 30, "read the workflows");
  const actions = new URL(".github/actions/", ROOT);
  let actionFiles = 0;
  for (const entry of readdirSync(actions, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    for (const name of ["action.yml", "action.yaml"]) {
      const url = new URL(`${entry.name}/${name}`, actions);
      let text;
      try {
        text = readFileSync(url, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") {
          // This directory uses the other spelling.
          continue;
        }
        throw error;
      }
      sources.push([`actions/${entry.name}/${name}`, text]);
      actionFiles += 1;
    }
  }
  assert.ok(actionFiles >= 1, "read at least one composite action file");
  for (const [file, source] of sources) {
    for (const block of runBlocks(source)) {
      assert.doesNotMatch(
        block,
        INPUT_EXPRESSION,
        `${file}: pass it through env:`
      );
    }
  }
});

test("the run-block scan sees an inputs expression", () => {
  const bad =
    "steps:\n  - run: |\n      echo $" + "{{ inputs.x }}\n  - run: echo ok\n";
  assert.equal(runBlocks(bad).length, 2);
  assert.match(runBlocks(bad)[0], INPUT_EXPRESSION);
  assert.doesNotMatch(runBlocks(bad)[1], INPUT_EXPRESSION);
});

test("the run-block scan reads every spelling of a run body", () => {
  const expr = (inner) => `\${{ ${inner} }}`;
  for (const text of [
    `steps:\n  - run: | # note\n      echo ${expr("inputs.x")}\n`,
    `steps:\n  - run: |2-\n      echo ${expr("inputs.x")}\n`,
    `steps:\n  - run:\n      echo ${expr("inputs.x")}\n`,
    `steps:\n  - run: echo a\n      ${expr("inputs.x")}\n`,
    `  - run: "echo a\n      ${expr("inputs.x")}"\n`,
    `steps:\n  - run: echo ${expr("format('{0}', inputs.x)")}\n`,
    `steps:\n  - run: echo ${expr("github.event.inputs.x")}\n`,
    `steps:\n  - run: echo ${expr("Inputs.x")}\n`,
    `steps:\n  - run: echo ${expr("github.event.Inputs.x")}\n`,
  ]) {
    assert.match(runBlocks(text).join("\n"), INPUT_EXPRESSION, text);
  }
  assert.doesNotMatch(
    runBlocks(`steps:\n  - run: echo ${expr("matrix.x")} inputs\n`).join("\n"),
    INPUT_EXPRESSION
  );
  for (const text of [
    "steps: [{ run: echo hi }]",
    '  - "run": echo hi',
    "  - run : echo hi",
    "steps:\n  - { name: a, run: echo hi }",
  ]) {
    assert.throws(() => runBlocks(text), UNSUPPORTED_RUN, text);
  }
});
