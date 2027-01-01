import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { emailPalette } from "../../packages/email-templates/src/components/palette.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const source = "packages/email-templates/src";
const paletteFile = `${source}/components/palette.ts`;
const api = "apps/api/fastapi";
const templates = `${api}/email-templates`;
const authApp = `${api}/src/auth/app_service.py`;
const hex =
  /(?<!&)#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])/giu;
const functions =
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\([^)]*\)/giu;
const codeTokens =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`/gu;
const namedWords = /[a-z][\w-]*/giu;
const styleValues =
  /(?:color|bgcolor|fills?|stroke|background(?:-image)?|border(?:-(?:left|right|top|bottom))?|(?:box|text)-shadow)\s*[:=]\s*["']?([^;"'<>}\n]+)/giu;
const issueReference =
  /\((?:ADR-\d{4}(?: decision \d+)?, )?#\d{3,5}\)|\b(?:issue|PR|Fixes|Closes)[ \t]+#\d{3,5}(?![\w-])/giu;
const pythonComment = /^\s*#.*$/gmu;
const templateComment = /<!--[\s\S]*?-->/gu;
const pythonAccent = /^DEFAULT_ACCENT(?::\s*\w+)?\s*=\s*"([^"]+)"/mu;
const pythonClientAccent = /^CLIENT_ACCENT\s*=\s*"([^"]+)"/mu;
const testFile = /\.(?:test|spec)\.[^.]+$/u;
const lightRoot = /:root\s*\{([^}]+)\}/u;
const actionValue = /--barrels-color-action:\s*([^;]+);/u;
const onActionValue = /--barrels-color-on-action:\s*([^;]+);/u;
const styleShorthand =
  /^(?:[-.\d]+(?:px|em|rem)?\s|inset\s|(?:linear|radial|conic)-gradient\()/iu;
const borderName =
  /\b(?:solid|dashed|dotted|double|groove|ridge|inset|outset)\s+([a-z]+)/giu;
const coloursByName = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
  cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod
  darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon
  darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray
  dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green
  greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon
  lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon
  lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen
  magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue
  mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy
  oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip
  peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown
  seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal
  thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent currentcolor`.split(
    /\s+/u
  )
);

function read(path) {
  return readFileSync(join(root, path), "utf8");
}

function filesUnder(path) {
  return readdirSync(join(root, path), { withFileTypes: true }).flatMap(
    (entry) => {
      const child = `${path}/${entry.name}`;
      return entry.isDirectory() ? filesUnder(child) : [child];
    }
  );
}

function colourValues(value) {
  const names = [...value.matchAll(styleValues)].flatMap(
    ([_, style]) => style.match(namedWords) ?? []
  );
  names.push(...[...value.matchAll(borderName)].map(([, name]) => name));
  if (styleShorthand.test(value)) {
    names.push(...(value.match(namedWords) ?? []));
  } else {
    names.push(value.trim());
  }
  return [
    ...(value.match(hex) ?? []),
    ...(value.match(functions) ?? []),
    ...names.filter((name) => coloursByName.has(name.toLowerCase())),
  ];
}

function sourceColours(content) {
  return [...content.matchAll(codeTokens)].flatMap(
    ([, double, single, template]) => {
      const literal = double ?? single ?? template;
      return literal === undefined ? [] : colourValues(literal);
    }
  );
}

function fallbackColours(path, content) {
  return colourValues(
    path.endsWith(".py")
      ? content.replace(pythonComment, "").replace(issueReference, "")
      : content.replace(templateComment, (comment) =>
          comment.replace(issueReference, "")
        )
  );
}

function normalize(value) {
  const lower = value.toLowerCase();
  return lower.length === 4 && lower.startsWith("#")
    ? lower.replace(/[\da-f]/gu, (digit) => digit + digit)
    : lower;
}

test("React email colour literals live in the palette", () => {
  const violations = filesUnder(source)
    .filter((path) => path !== paletteFile && !testFile.test(path))
    .flatMap((path) =>
      [...new Set(sourceColours(read(path)))].map(
        (colour) => `${path}: ${colour}`
      )
    );
  assert.deepEqual(violations, []);
});

// The account and test fallbacks keep their legacy page, text, divider and button colours.
const legacyAccount = new Set([
  "#fafbfc",
  "#333333",
  "#555555",
  "#cccccc",
  "#009688",
]);
const legacyAccountFile =
  /\/(?:new_account|reset_password|test_email)\.(?:html|mjml)$/u;

test("fallbacks and inline Python styles use palette values or reviewed exceptions", () => {
  const palette = new Set(Object.values(emailPalette).map(normalize));
  const paths = [
    ...filesUnder(`${templates}/build`),
    ...filesUnder(`${templates}/src`),
    `${api}/src/subscriptions/pages.py`,
    authApp,
    `${api}/src/email_layout.py`,
    `${api}/src/email_colour.py`,
  ];
  const found = new Map();
  const violations = paths.flatMap((path) => {
    const content = read(path);
    // Read Python as plain text: an apostrophe in a docstring would hide the rest
    // of the file from a search for quoted strings.
    const colours = fallbackColours(path, content);
    found.set(path, new Set(colours.map(normalize)));
    return [...new Set(colours)]
      .filter((colour) => {
        const value = normalize(colour);
        return !(
          palette.has(value) ||
          (legacyAccountFile.test(path) && legacyAccount.has(value)) ||
          // The sign-in and confirmation emails have an existing inline button.
          (path === authApp && value === "#0b2a5b")
        );
      })
      .map((colour) => `${path}: ${colour}`);
  });
  assert.deepEqual(violations, []);
  // The Python card carries these roles; missing one means the search lost its place.
  const { ink, card, codeBackground, secondaryText, divider, mutedChipText } =
    emailPalette;
  for (const colour of [
    ink,
    card,
    codeBackground,
    secondaryText,
    divider,
    mutedChipText,
  ]) {
    assert.ok(found.get(`${api}/src/email_layout.py`).has(colour), colour);
  }
  // Other roles share the default accent's value, so the set alone cannot hold it.
  assert.equal(
    read(`${api}/src/email_colour.py`).match(pythonAccent)?.[1],
    emailPalette.accentDefault
  );
  assert.equal(
    read(`${api}/src/email_colour.py`).match(pythonClientAccent)?.[1],
    emailPalette.clientAccent
  );
});

test("roles that share a value in the fallbacks change together", () => {
  // The fallbacks hold values, not roles. When two of these roles part, go through
  // every fallback by hand, give each use its own value, then take the pair out here.
  for (const [first, second] of [
    ["card", "onAction"],
    ["detailDivider", "mutedChipBackground"],
  ]) {
    assert.equal(
      emailPalette[first],
      emailPalette[second],
      `${first} and ${second} are one value in the fallback emails`
    );
  }
});

test("the colour search sees every way to write a colour", () => {
  for (const [text, colour] of [
    ["color: oklch(60% 0.2 250)", "oklch(60% 0.2 250)"],
    ["color: hwb(200 10% 10%)", "hwb(200 10% 10%)"],
    ["color: lab(50% 40 59)", "lab(50% 40 59)"],
    ["color: color(display-p3 1 0 0)", "color(display-p3 1 0 0)"],
    ["thin solid red", "red"],
    ["calc(1px + 2px) solid red", "red"],
    ["border-top:1px solid #123456", "#123456"],
  ]) {
    assert.ok(colourValues(text).includes(colour), text);
  }
  assert.deepEqual(colourValues("The reader is well read."), []);
});

const referenceExamples =
  "(#1234), Issue #1235, pr #1236, FIXES #1237, closes #1238, (ADR-0072 decision 2, #2541)";

test("Python fallback scanning preserves numeric hex colours", () => {
  assert.deepEqual(
    fallbackColours(
      "example.py",
      `"""See ${referenceExamples}."""
INK = "#000"
style = "box-shadow: 1px 2px #333; background: linear-gradient(#999, #fff)"`
    ),
    ["#000", "#333", "#999", "#fff"]
  );
});

test("HTML and MJML comments ignore references and still expose colours", () => {
  for (const extension of ["html", "mjml"]) {
    assert.deepEqual(
      fallbackColours(
        `example.${extension}`,
        `<!-- See ${referenceExamples}. Old swatch: #999. -->
<a href="#1234" style="color: #000">Example</a>`
      ),
      ["#999", "#1234", "#000"]
    );
  }
});

function checkDesignColours(doc) {
  const section = doc.split("## Colour\n")[1]?.split("\n## ")[0];
  assert.ok(section);
  const { page, card, ink, body, muted, onAction } = emailPalette;
  const named = new Set(section.match(hex));
  for (const colour of [page, card, ink, body, muted, onAction]) {
    assert.ok(
      named.has(colour),
      `docs/email-design.md does not name ${colour}`
    );
  }
  const palette = new Set(Object.values(emailPalette).map(normalize));
  for (const colour of named) {
    assert.ok(
      palette.has(normalize(colour)),
      `docs/email-design.md lists colour outside the palette: ${colour}`
    );
  }
}

test("email design names the current palette values", () => {
  checkDesignColours(read("docs/email-design.md"));
});

test("email design rejects a retired colour even when all current values are present", () => {
  const doc = read("docs/email-design.md");
  assert.throws(
    () =>
      checkDesignColours(
        doc.replace("## Colour\n", "## Colour\n\nOld: `#123456`\n")
      ),
    {
      message: "docs/email-design.md lists colour outside the palette: #123456",
    }
  );
});

test("email actions match the Barrels light action tokens", () => {
  const css = read("packages/ui/src/styles/barrels.css");
  const light = css.match(lightRoot)?.[1];
  const onAction = light?.match(onActionValue)?.[1];
  const action = light?.match(actionValue)?.[1];
  assert.equal(emailPalette.onAction, onAction);
  assert.equal(emailPalette.accentDefault, action);
  assert.equal(emailPalette.letterAction, action);
});
