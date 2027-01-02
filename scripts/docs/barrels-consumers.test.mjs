import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const repo = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, repo), "utf8");
const ui = JSON.parse(read("packages/ui/package.json"));
const source = read(
  `packages/ui/${ui.exports["./styles/*"].replaceAll("*", "barrels")}`
);
const deviceModes = {
  light: [":root"],
  dark: ["@media (prefers-color-scheme: dark)", ":root:not(.barrels-theme)"],
};

const classModes = {
  light: deviceModes.light,
  dark: [":root.barrels-theme.dark"],
  manualLightOnDark: deviceModes.light,
  manualDarkOnLight: [":root.barrels-theme.dark"],
  manualLightOnLight: deviceModes.light,
  manualDarkOnDark: [":root.barrels-theme.dark"],
};
const plainRoles = {
  blue: "action",
  "field-line": "field-border",
  ground: "background",
  ink: "foreground",
  line: "border",
  mist: "surface",
  muted: "muted-foreground",
  negative: "negative",
  "on-blue": "on-action",
  positive: "positive",
};

const classRoles = { ...plainRoles, link: "link", "on-status": "background" };

const consumers = [
  { app: "bus", base: "apps/pwa" },
  { app: "carpark", base: "apps/pwa", baseLight: true },
  { app: "janitor", base: "apps/pwa" },
  { app: "salesbus", base: "apps/pwa" },
  { app: "shopkeeper", base: "apps/pwa" },
  {
    app: "learn",
    stylesheet: "src/app/globals.css",
    prefix: "--learn-",
    modes: deviceModes,
    roles: plainRoles,
  },
  {
    app: "account",
    stylesheet: "src/app/globals.css",
    prefix: "--account-",
    modes: classModes,
    roles: classRoles,
  },
  {
    app: "auth",
    stylesheet: "src/app/globals.css",
    prefix: "--auth-",
    modes: classModes,
    roles: classRoles,
  },
];

const exceptions = {
  "apps/web/account/src/app/globals.css": {
    reason:
      "The existing password and warning amber has a separate contrast requirement.",
    literals: ["--account-warning: #b36b00", "--account-warning: #ffb020"],
  },
  "apps/web/account/src/components/app-gallery/app-sheet.tsx": {
    reason: "The translucent black modal scrim has no Barrels colour role.",
    literals: ["bg-black"],
  },
  "apps/web/auth/src/app/globals.css": {
    reason:
      "The existing warning amber and transparent selection mix are app styling.",
    literals: [
      "--auth-warning: #b36b00",
      "--auth-warning: #ffb020",
      "background: transparent",
    ],
  },
  "apps/web/auth/src/components/google-mark.tsx": {
    reason: "The Google sign-in mark uses Google's brand colours.",
    literals: ["#EA4335", "#4285F4", "#FBBC05", "#34A853"],
  },
  "apps/web/learn/src/app/myrote/myrote.module.css": {
    reason:
      "MYROTE is a client's course with its own palette and hero artwork.",
    literals: [
      "--background: #fffaf0",
      "--foreground: #173d3b",
      "--card: #ffffff",
      "--muted: #edf3eb",
      "--muted-foreground: #4c6259",
      "--primary: #1f5f57",
      "--primary-foreground: #fff8ed",
      "--border: #d5e2d8",
      "--input: #6a7c73",
      "--ring: #1f5f57",
      "color: #fff8ed",
      "background-color: #173d3b",
      "color: #c5d5cc",
      "color: #173d3b",
      "background-color: #f2a36d",
      "background-color: #ffc18d",
      "outline: #fff8ed",
      "--background: #0f2423",
      "--foreground: #fff8ed",
      "--card: #173533",
      "--muted: #1d4240",
      "--muted-foreground: #b9cdc3",
      "--primary: #f2a36d",
      "--primary-foreground: #173d3b",
      "--border: #2f5650",
      "--input: #8fb0a4",
      "--ring: #f2a36d",
    ],
  },
};

// A game's full-screen stage draws its own world in its own colours
// (docs/design/barrels.md). The pages around it are still checked.
const gameStages = new Set(["apps/web/learn/src/island"]);

const authStylesheet = "apps/web/auth/src/app/globals.css";
// The generated block already has its own design-system:check parity check.
const generatedFoundation =
  /(\/\* BEGIN BARRELS DESIGN SYSTEM V1 \*\/)[\s\S]*?(\/\* END BARRELS DESIGN SYSTEM V1 \*\/)/u;

function appStylesheet(file, css) {
  return file === authStylesheet
    ? css.replace(generatedFoundation, "$1$2")
    : css;
}

const cssComment = /\/\*[\s\S]*?\*\//gu;
const cssDeclaration = /(?:^|[;{])\s*([\w-]+)\s*:\s*([^{};]+)(?=[;}])/gu;
const customProperty = /(--[\w-]+):\s*([^;]+);/gu;
const varReference = /^var\((--[\w-]+)\)$/u;
const imports = /^\s*@import\s+["']@barrelsgd\/ui\/styles\/barrels["']\s*;/mu;
const properties = (css) =>
  Array.from(css.matchAll(customProperty), ([, name, value]) => [
    name,
    value.trim(),
  ]);

// These are the selector paths of the palette blocks, from outer to inner.
function ruleBody(css, selectors) {
  let remaining = css;
  for (const selector of selectors) {
    const start = remaining.indexOf(`${selector} {`);
    assert.ok(start >= 0, `Missing CSS block for ${selector}`);
    remaining = remaining.slice(start + selector.length + 2);
  }
  return remaining.slice(0, remaining.indexOf("}"));
}

const sourceCss = source.replace(cssComment, "");
const sourceLight = ruleBody(sourceCss, deviceModes.light);
const sourceDark = ruleBody(sourceCss, deviceModes.dark);
const sourceManualDark = ruleBody(sourceCss, classModes.manualDarkOnLight);
const darkProperties = new Map(properties(sourceDark));

function sourceEdit(role, isDark) {
  const canonical = `--barrels-color-${role}`;
  return isDark
    ? darkProperties.get(canonical)?.match(varReference)?.[1]
    : canonical;
}

function resolve(propertiesByName, name) {
  const value = propertiesByName.get(name);
  const reference = value?.match(varReference);
  return reference ? resolve(propertiesByName, reference[1]) : value;
}

function checkAliases(css, { prefix, roles, modes }) {
  assert.match(css, imports);
  const light = ruleBody(css, [":root"]);
  const aliases = new Map(properties(light));
  const sharedAliases = new Map(properties(sourceLight));
  for (const [suffix, role] of Object.entries(roles)) {
    const local = prefix + suffix;
    const canonical = `--barrels-color-${role}`;
    const shared = aliases.get(local)?.match(varReference)?.[1];
    assert.equal(sharedAliases.get(shared), `var(${canonical})`, local);
    assert.deepEqual(
      properties(css).filter(([name]) => name === local),
      [[local, `var(${shared})`]]
    );

    for (const [mode, selectors] of Object.entries(modes)) {
      const isDark = mode === "dark" || mode.startsWith("manualDark");
      const palette = ruleBody(sourceCss, selectors);
      const edit = sourceEdit(role, isDark);
      const cascade = new Map(properties(sourceLight + palette + light));
      assert.ok(edit && cascade.has(edit), `${local} in ${mode}`);
      cascade.set(edit, isDark ? "#654321" : "#123456");
      assert.equal(
        resolve(cascade, local),
        cascade.get(edit),
        `${local} in ${mode}`
      );
    }
  }
}

test("manual themes use the same palette as device themes", () => {
  const overrides = new Map(properties(sourceManualDark));
  const dark = new Map(properties(sourceLight + sourceDark));
  for (const role of Object.values(classRoles)) {
    const token = `--barrels-color-${role}`;
    assert.equal(overrides.get(token), dark.get(token));
  }
});

const caskMark = /\bcask\b/u;
const oldMark = /\bBands (?:logo|lockup)\b/u;
const whitespace = /\s+/u;

test("the account and auth docs name the cask", () => {
  for (const file of [
    "apps/web/auth/AGENTS.md",
    "docs/design/account.md",
    "docs/web/auth-reference.md",
    "docs/web/account-reference.md",
  ]) {
    const document = read(file);
    assert.match(document, caskMark, file);
    assert.doesNotMatch(document, oldMark, file);
  }
});

test("both repository overviews describe the shared Plain phone palette", () => {
  for (const file of [
    "docs/technical-overview.md",
    "docs/portfolio/repository-delivery-map.md",
  ]) {
    assert.ok(
      read(file).includes(
        "`--color-pwa-*` colours or imports the shared Plain palette"
      ),
      file
    );
  }
});

const kit = JSON.parse(read("packages/pwa-kit/package.json"));
const plainPath = `packages/pwa-kit/${kit.exports["./styles/*"].replaceAll("*", "plain")}`;
const plain = read(plainPath).replace(cssComment, "");
const baseImport = /@import\s+["']@barrelsgd\/pwa-kit\/styles\/base["']\s*;/u;
const plainImport = /@import\s+["']@barrelsgd\/pwa-kit\/styles\/plain["']\s*;/u;
const htmlClassName = /<html\b[^>]*?\sclassName="([^"]*)"/u;
const themeMeta = /content="([^"]+)" name="theme-color"/u;
const plainTheme = ruleBody(plain, ["@theme"]);
const plainLight = ruleBody(plain, [":root:where(:not(.pwa-base-light))"]);
const plainDark = ruleBody(plain, [
  "@media (prefers-color-scheme: dark)",
  ":root",
]);
const kitTheme = ruleBody(
  read("packages/pwa-kit/src/styles/base.css").replace(cssComment, ""),
  ["@theme"]
);
const pageTone = "--color-pwa-background";
const phoneConsumers = consumers.filter(({ base }) => base === "apps/pwa");
const phoneLightTone = resolve(
  new Map(properties(sourceLight + plainTheme)),
  pageTone
);
const phoneDarkTone = resolve(
  new Map(properties(sourceLight + sourceDark + plainTheme + plainDark)),
  pageTone
);

function luminance(hex) {
  const [red, green, blue] = [1, 3, 5].map((index) => {
    const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.040_45
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

test("Parking's shared accent meets text and border contrast in both themes", () => {
  for (const [mode, dark] of [
    ["light", ""],
    ["dark", sourceDark],
  ]) {
    const tokens = new Map(
      properties(
        kitTheme + sourceLight + dark + plainTheme + (dark ? plainDark : "")
      )
    );
    for (const [first, second, minimum] of [
      ["accent", "background", 4.5],
      ["on-accent", "accent", 4.5],
      // The grey surface uses normal text. The action can still be a border.
      ["accent", "surface", 3],
    ]) {
      const colours = [first, second].map((role) =>
        luminance(resolve(tokens, `--color-pwa-${role}`))
      );
      const ratio =
        (Math.max(...colours) + 0.05) / (Math.min(...colours) + 0.05);
      assert.ok(ratio >= minimum, `${mode} ${first} / ${second}: ${ratio}:1`);
    }
  }
});

for (const { app, base } of phoneConsumers) {
  const dir = `${base}/${app}/src/app`;
  exceptions[`${dir}/layout.tsx`] = {
    reason: "Next.js viewport metadata requires a value before CSS loads.",
    literals: [phoneLightTone, phoneDarkTone],
  };
  exceptions[`${dir}/manifest.ts`] = {
    reason: "The install manifest cannot read CSS.",
    literals: [phoneLightTone],
  };
}

function checkPhoneAliases(dir, { baseLight }) {
  const css = read(`${dir}/src/styles/app.css`).replace(cssComment, "");
  assert.match(css, imports);
  assert.match(css, baseImport);
  assert.match(css, plainImport);
  assert.ok(css.search(baseImport) < css.search(plainImport));
  assert.ok(css.search(imports) < css.search(plainImport));
  const classes = read(`${dir}/src/app/layout.tsx`).match(htmlClassName)?.[1];
  assert.equal(
    classes?.split(whitespace).includes("pwa-base-light") ?? false,
    Boolean(baseLight)
  );
  const overrides = properties(css).filter(([name]) =>
    name.startsWith("--color-pwa-")
  );
  assert.deepEqual(overrides, []);

  const shared = properties(sourceLight);
  const light = properties(plainTheme + (baseLight ? "" : plainLight));
  const dark = properties(plainDark);
  const aliases = {
    background: "background",
    "on-accent": "on-action",
    accent: "action",
    ...(baseLight ? {} : { "on-bad": "paper", text: "foreground" }),
  };
  for (const [role, barrelsRole] of Object.entries(aliases)) {
    const local = `--color-pwa-${role}`;
    const canonical = `--barrels-color-${barrelsRole}`;
    const edited = "#123456";
    const lightEdit = new Map([
      ...shared,
      [canonical, edited],
      ...light,
      ...overrides,
    ]);
    assert.equal(new Map(light).get(local), `var(${canonical})`);
    assert.equal(resolve(lightEdit, local), edited);
  }
  // Dark follows the phone preset because its ramp has different values.
  const original = new Map(dark).get(pageTone);
  const edited = "#654321";
  assert.ok(original && original !== edited);
  const changed = plainDark.replace(
    `${pageTone}: ${original};`,
    `${pageTone}: ${edited};`
  );
  const darkEdit = new Map([
    ...shared,
    ...properties(sourceDark),
    ...light,
    ...overrides,
    ...properties(changed),
  ]);
  assert.equal(resolve(darkEdit, pageTone), edited);
  for (const [role, sharedRole] of [
    ["accent", "action"],
    ["on-accent", "on-action"],
  ]) {
    const local = `--color-pwa-${role}`;
    const canonical = `--barrels-color-${sharedRole}`;
    assert.equal(darkEdit.get(local), `var(${canonical})`);
    darkEdit.set(canonical, edited);
    assert.equal(resolve(darkEdit, local), edited);
  }
}

test("phone viewport and manifest colours follow their CSS page tones", () => {
  const light = phoneLightTone;
  const dark = phoneDarkTone;
  assert.ok(light && dark);
  for (const { app, base } of phoneConsumers) {
    const dir = `${base}/${app}/src/app`;
    const layout = read(`${dir}/layout.tsx`);
    const manifest = read(`${dir}/manifest.ts`);
    for (const [mode, tone] of [
      ["light", light],
      ["dark", dark],
    ]) {
      assert.equal(
        layout.match(
          new RegExp(
            `media: "\\(prefers-color-scheme: ${mode}\\)", color: "([^"]+)"`,
            "u"
          )
        )?.[1],
        tone,
        `${app} viewport ${mode}`
      );
    }
    for (const field of ["background_color", "theme_color"]) {
      assert.equal(
        manifest.match(new RegExp(`${field}: "([^"]+)"`, "u"))?.[1],
        light,
        `${app} ${field}`
      );
    }
  }
  const scanner = "apps/pwa/printix";
  const scannerTone = resolve(
    new Map(
      properties(read(`${scanner}/src/styles/app.css`).replace(cssComment, ""))
    ),
    pageTone
  );
  assert.ok(scannerTone);
  const manifest = JSON.parse(read(`${scanner}/public/manifest.webmanifest`));
  assert.equal(manifest.background_color, scannerTone);
  assert.equal(manifest.theme_color, scannerTone);
  assert.equal(
    read(`${scanner}/index.html`).match(themeMeta)?.[1],
    scannerTone
  );
});

// CSS named colours, including aliases and the transparent keyword.
const namedColours = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue
  blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue
  cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey
  darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon
  darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet
  deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen
  fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
  hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon
  lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey
  lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey
  lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine
  mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen
  mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite
  navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen
  paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple
  rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell
  sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal
  thistle tomato transparent turquoise violet wheat white whitesmoke yellow yellowgreen`.split(
    /\s+/u
  )
);
const urlFunction = /\burl\([^)]*\)/giu;
const hex =
  /(?<![\w#])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])/giu;
const colourFunction =
  /\b(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\(\s*(?:[+-]?(?:\d|\.\d)|none\b)[^()]*\)/giu;
const word = /(?<![\w-])[a-z]+(?![\w-])/giu;
const colourProperty =
  /^(?:--|.*(?:color|colour)|background|border|outline|fill|stroke|.*shadow|textDecoration)/iu;
const nonNewline = /[^\r\n]/gu;
const jsToken =
  /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1/gu;
const jsColourDeclaration =
  /(?:^|[\s{,])(?:["'])?([\w-]+)(?:["'])?\s*[:=]\s*\{?\s*["']([^"'\r\n]*)["']/gu;
const idOrFragment =
  /(?:\b(?:id|href|htmlFor|aria-controls|aria-labelledby|aria-describedby)\s*[:=]\s*\{?\s*|\b(?:getElementById|querySelector(?:All)?)\(\s*)$/u;
const issueNumber = /^#\d+$/u;
const standalonePaint =
  /^(?:[\w-]*gradient|color-mix|rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\(/iu;
const standaloneHex = /^#[\da-f]+$/iu;
const paletteClass =
  /\b(?:text|bg|border|outline|ring(?:-offset)?|shadow|divide|decoration|accent|caret|fill|stroke|from|via|to|placeholder)-(?:black|white|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|mauve|olive|mist|taupe)-(?:50|[1-9]00|950))(?![\w-])/gu;
const arbitraryValue =
  /(?:\b(?:text|bg|border|outline|ring(?:-offset)?|shadow|divide|decoration|accent|caret|fill|stroke|from|via|to|placeholder)-\[|\[(?:color|background(?:-color)?|border-color|fill|stroke):)([^\]]+)\]/gu;

function literalValues(value, named) {
  const css = value.replace(urlFunction, "");
  return [
    ...Array.from(css.matchAll(hex), ([colour]) => colour),
    ...Array.from(css.matchAll(colourFunction), ([start]) => start),
    ...(named
      ? (css.match(word) ?? []).filter((name) =>
          namedColours.has(name.toLowerCase())
        )
      : []),
  ];
}

const applyRule = /@apply\s+([^;]+);/gu;

function utilityLiterals(value) {
  return [
    ...(value.match(paletteClass) ?? []),
    ...Array.from(value.matchAll(arbitraryValue)).flatMap(([, arbitrary]) =>
      literalValues(arbitrary, true)
    ),
  ];
}

function cssLiterals(input) {
  const css = input.replace(cssComment, "");
  return [
    ...Array.from(css.matchAll(cssDeclaration)).flatMap(([, property, value]) =>
      literalValues(value, colourProperty.test(property)).map(
        (colour) => `${property}: ${colour}`
      )
    ),
    ...Array.from(css.matchAll(applyRule)).flatMap(([, utilities]) =>
      utilityLiterals(utilities)
    ),
  ];
}

function sourceLiterals(file, input) {
  if (file.endsWith(".css")) {
    return cssLiterals(appStylesheet(file, input));
  }
  const strings = [];
  const code = input.replace(jsToken, (token, quote, offset) => {
    if (!quote) {
      return token.replace(nonNewline, " ");
    }
    const value = token.slice(1, -1);
    if (!idOrFragment.test(input.slice(0, offset))) {
      strings.push({ value, template: quote === "`" });
    }
    return token;
  });
  const findings = Array.from(code.matchAll(jsColourDeclaration)).flatMap(
    ([, property, value]) =>
      colourProperty.test(property) ? literalValues(value, true) : []
  );
  for (const { value, template } of strings) {
    findings.push(...utilityLiterals(value));
    if (template) {
      findings.push(...cssLiterals(`{${value};}`));
    }
    if (
      standalonePaint.test(value) ||
      (standaloneHex.test(value) && !issueNumber.test(value))
    ) {
      findings.push(...literalValues(value, true));
    }
  }
  return [...new Set(findings)];
}

const sourceFile = /\.(?:css|m?js|tsx?)$/u;
const testFile = /(?:\.|-)(?:test|spec)\.[^.]+$/u;
const ignoredDirectories = new Set([
  "node_modules",
  "out",
  "dist",
  "coverage",
  "__tests__",
  "__fixtures__",
  "tests",
  "e2e",
]);

function* sources(dir) {
  for (const entry of readdirSync(new URL(`${dir}/`, repo), {
    withFileTypes: true,
  })) {
    const path = `${dir}/${entry.name}`;
    if (entry.name.startsWith(".") || gameStages.has(path)) {
      continue;
    }
    if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) {
      yield* sources(path);
    }
    if (entry.isFile() && sourceFile.test(path) && !testFile.test(path)) {
      yield path;
    }
  }
}

const htmlOpeningTag = /^[ \t]*<html\s[^>]*>/mu;
const jsxClassName = /\sclassName\s*=\s*(?:\{\s*)?(["'`])([\s\S]*?)\1/u;
const interpolation = /\$\{[^}]*\}/gu;
const classSeparator = /\s+/u;

function hasBarrelsThemeOnHtml(input) {
  const html = input.match(htmlOpeningTag)?.[0];
  const className = html?.match(jsxClassName)?.[2];
  return (
    className
      ?.replace(interpolation, "\0")
      .split(classSeparator)
      .includes("barrels-theme") ?? false
  );
}

test("Barrels theme opt-in belongs to the HTML class list", () => {
  assert.ok(hasBarrelsThemeOnHtml('<html className="barrels-theme">'));
  const font = "$" + "{font}";
  assert.ok(
    hasBarrelsThemeOnHtml(`<html className={\`barrels-theme ${font}\`}>`)
  );
  for (const input of [
    '<html lang="en"><body className="barrels-theme">',
    '<html className="other" data-theme="barrels-theme">',
    '<html className="other-barrels-theme">',
  ]) {
    assert.equal(hasBarrelsThemeOnHtml(input), false, input);
  }
});

test("the Barrels stylesheet header describes both dark selectors", () => {
  const header = source.split("*/", 1)[0];
  assert.ok(header.includes("Dark follows the device without barrels-theme"));
  assert.ok(header.includes("<html> has both barrels-theme and dark"));
  assert.ok(ruleBody(sourceCss, deviceModes.dark));
  assert.ok(ruleBody(sourceCss, classModes.dark));
});

for (const consumer of consumers) {
  const dir = `${consumer.base ?? "apps/web"}/${consumer.app}`;
  test(`${consumer.app} follows Barrels source edits in its theme modes`, () => {
    if (consumer.base === "apps/pwa") {
      checkPhoneAliases(dir, consumer);
      return;
    }
    if (consumer.modes === classModes) {
      const layout = `${dir}/src/app/layout.tsx`;
      assert.ok(hasBarrelsThemeOnHtml(read(layout)), layout);
    }
    const file = `${dir}/${consumer.stylesheet}`;
    checkAliases(
      appStylesheet(file, read(file)).replace(cssComment, ""),
      consumer
    );
  });

  if (consumer.modes === classModes) {
    test(`${consumer.app} opts out of device dark tokens in the global error document`, () => {
      const boundary = `${dir}/src/app/global-error.tsx`;
      assert.ok(hasBarrelsThemeOnHtml(read(boundary)), boundary);
    });
  }

  test(`${consumer.app} has only reviewed literal colours`, () => {
    const reviewed = Object.entries(exceptions).filter(([path]) =>
      path.startsWith(`${dir}/`)
    );
    const files = new Set(sources(dir));
    for (const [file, exception] of reviewed) {
      assert.ok(
        files.has(file) && exception.reason && exception.literals.length,
        file
      );
    }
    for (const file of files) {
      assert.deepEqual(
        sourceLiterals(file, read(file)).sort(),
        [...(exceptions[file]?.literals ?? [])].sort(),
        file
      );
    }
  });
}

test("the Plain phone stylesheet has only reviewed literal colours", () => {
  const approved = {
    // Plain's existing light panel, divider, secondary text and refusal tones.
    light: [
      "surface: #f4f4f4",
      "rule: #d6d6d6",
      "muted: #55595f",
      "bad: #b42318",
    ],
    // The existing dark phone ramp and refusal pair.
    dark: [
      "background: #0e0e0f",
      "surface: #1a1a1c",
      "rule: #3a3a3e",
      "text: #f2f2f2",
      "muted: #b4b7bd",
      "bad: #ff8a80",
      "on-bad: #1a0000",
    ],
  };
  for (const [css, pairs] of [
    [plainLight, approved.light],
    [plainDark, approved.dark],
  ]) {
    assert.deepEqual(
      cssLiterals(`{${css}}`).sort(),
      pairs.map((pair) => `--color-pwa-${pair}`).sort()
    );
  }
  assert.equal(
    cssLiterals(plain).length,
    approved.light.length + approved.dark.length
  );
  // The action follows the shared Barrels blue at night too.
  const dark = new Map(properties(plainDark));
  assert.equal(dark.get("--color-pwa-accent"), "var(--barrels-color-action)");
  assert.equal(
    dark.get("--color-pwa-on-accent"),
    "var(--barrels-color-on-action)"
  );
});

test("the literal check catches CSS and app paint", () => {
  assert.deepEqual(
    sourceLiterals(
      "page.css",
      ".a { color: rebeccapurple; background: rgb(0 0 0); outline: 1px solid #abcd; fill: hsl(0 0% 0%); --tone: oklch(.5 .2 10); stroke: lab(50 20 5); @apply bg-rose-100; }"
    ),
    [
      "color: rebeccapurple",
      "background: rgb(0 0 0)",
      "outline: #abcd",
      "fill: hsl(0 0% 0%)",
      "--tone: oklch(.5 .2 10)",
      "stroke: lab(50 20 5)",
      "bg-rose-100",
    ]
  );
  assert.deepEqual(
    sourceLiterals(
      "page.tsx",
      'const style = { borderColor: "navy", color: "#123456" }; <p className="text-red-500 bg-[#fff] hover:[color:coral]" />;'
    ),
    ["navy", "#123456", "text-red-500", "#fff", "coral"]
  );
});

test("the literal check ignores comments, fragment IDs, issue references and token styles", () => {
  assert.deepEqual(
    sourceLiterals(
      "page.css",
      "/* color: red */ #abc { fill: url(#abc); color: var(--red); background: color-mix(in srgb, var(--blue), currentColor); }"
    ),
    []
  );
  assert.deepEqual(
    sourceLiterals(
      "page.tsx",
      '// "bg-[#fff]"\n/* color: "red" */ const issue = "#123456"; <a href="#abc" id="abc" className="text-gm-body bg-[var(--background)]">Read #abc</a>;'
    ),
    []
  );
});

test("only Auth's generated foundation is exempt from the literal check", () => {
  const css = `
    :root { --before: #123456; }
    /* BEGIN BARRELS DESIGN SYSTEM V1 */
    :root { --generated: #abcdef; }
    /* END BARRELS DESIGN SYSTEM V1 */
    :root { --after: #654321; }
  `;
  assert.deepEqual(sourceLiterals(authStylesheet, css), [
    "--before: #123456",
    "--after: #654321",
  ]);
  assert.deepEqual(sourceLiterals("another-app.css", css), [
    "--before: #123456",
    "--generated: #abcdef",
    "--after: #654321",
  ]);
});
