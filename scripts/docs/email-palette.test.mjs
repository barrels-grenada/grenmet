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
const functions = /\b(?:rgba?|hsla?)\([^)]*\)/giu;
const codeTokens =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`/gu;
const namedWords = /[a-z][\w-]*/giu;
const styleValues =
  /(?:color|bgcolor|fills?|stroke|background(?:-image)?|border(?:-(?:left|right|top|bottom))?|(?:box|text)-shadow)\s*[:=]\s*["']?([^;"'<>}\n]+)/giu;
// An issue number such as "(#1234)", unless it stands where a style value does.
const issueNumber = /(?<![:=]\s*["']?|\bsolid\s+)#\d{3,5}(?![\w-])/gu;
const pythonComment = /^\s*#.*$/gmu;
const testFile = /\.(?:test|spec)\.[^.]+$/u;
const lightRoot = /:root\s*\{([^}]+)\}/u;
const onActionValue = /--barrels-color-on-action:\s*([^;]+);/u;
const styleShorthand =
  /^(?:[-.\d]+(?:px|em|rem)?\s|inset\s|(?:linear|radial|conic)-gradient\()/iu;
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
  const violations = paths.flatMap((path) => {
    const content = read(path);
    const colours = path.endsWith(".py")
      ? sourceColours(
          content.replace(pythonComment, "").replace(issueNumber, "")
        )
      : colourValues(content);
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
});

test("email design names the current palette values", () => {
  const section = read("docs/email-design.md")
    .split("## Colour\n")[1]
    ?.split("\n## ")[0];
  assert.ok(section);
  const { page, card, ink, body, muted, accentDefault, onAction } =
    emailPalette;
  assert.deepEqual(section.match(hex), [
    page,
    card,
    ink,
    body,
    muted,
    accentDefault,
    onAction,
  ]);
});

test("email action text matches the Barrels light action text", () => {
  const css = read("packages/ui/src/styles/barrels.css");
  const light = css.match(lightRoot)?.[1];
  const onAction = light?.match(onActionValue)?.[1];
  assert.equal(emailPalette.onAction, onAction);
});
