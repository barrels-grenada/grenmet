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
  dark: ["@media (prefers-color-scheme: dark)", ":root"],
};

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
    roles: {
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
    },
  },
];

const exceptions = {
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

function resolve(propertiesByName, name) {
  const value = propertiesByName.get(name);
  const reference = value?.match(varReference);
  return reference ? resolve(propertiesByName, reference[1]) : value;
}

function checkAliases(css, { prefix, roles, modes }) {
  assert.match(css, imports);
  const light = ruleBody(css, modes.light);
  const dark = ruleBody(css, modes.dark);
  for (const [suffix, canonicalSuffix] of Object.entries(roles)) {
    const local = prefix + suffix;
    const shared = `--barrels-${suffix}`;
    const canonical = `--barrels-color-${canonicalSuffix}`;
    assert.equal(new Map(properties(light)).get(local), `var(${shared})`);
    assert.deepEqual(
      properties(css).filter(([name]) => name === local),
      [[local, `var(${shared})`]]
    );
    assert.equal(
      new Map(properties(sourceLight)).get(shared),
      `var(${canonical})`
    );

    for (const [sourceMode, edited, isDark] of [
      [sourceLight, "#123456", false],
      [sourceDark, "#654321", true],
    ]) {
      const original = new Map(properties(sourceMode)).get(canonical);
      assert.ok(original && original !== edited, canonical);
      const changed = sourceMode.replace(
        `${canonical}: ${original};`,
        `${canonical}: ${edited};`
      );
      const cascade = new Map(
        properties(
          isDark ? sourceLight + changed + light + dark : changed + light
        )
      );
      assert.equal(resolve(cascade, local), edited, local);
    }
  }
}

const kit = JSON.parse(read("packages/pwa-kit/package.json"));
const plainPath = `packages/pwa-kit/${kit.exports["./styles/*"].replaceAll("*", "plain")}`;
const plain = read(plainPath).replace(cssComment, "");
const plainImport = /@import\s+["']@barrelsgd\/pwa-kit\/styles\/plain["']\s*;/u;
const baseLightClass = /\bpwa-base-light\b/u;
const themeMeta = /content="([^"]+)" name="theme-color"/u;
const hexDeclarationValue = /: #[a-f0-9]{6}$/iu;
const plainTheme = ruleBody(plain, ["@theme"]);
const plainLight = ruleBody(plain, [":root:where(:not(.pwa-base-light))"]);
const plainDark = ruleBody(plain, deviceModes.dark);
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
exceptions["apps/pwa/carpark/src/styles/app.css"] = {
  reason: "Parking retains its own light action colour.",
  literals: ["--color-pwa-accent: #1d4ed8"],
};

function checkPhoneAliases(dir, { baseLight }) {
  const css = read(`${dir}/src/styles/app.css`).replace(cssComment, "");
  assert.match(css, imports);
  assert.match(css, plainImport);
  assert.ok(css.search(imports) < css.search(plainImport));
  assert.equal(
    baseLightClass.test(read(`${dir}/src/app/layout.tsx`)),
    Boolean(baseLight)
  );
  const overrides = properties(css).filter(([name]) =>
    name.startsWith("--color-pwa-")
  );
  assert.deepEqual(
    overrides.map(([name]) => name),
    baseLight ? ["--color-pwa-accent"] : []
  );

  const shared = properties(sourceLight);
  const light = properties(plainTheme + (baseLight ? "" : plainLight));
  const dark = properties(plainDark);
  const aliases = {
    background: "background",
    "on-accent": "on-action",
    ...(baseLight
      ? {}
      : { accent: "action", "on-bad": "paper", text: "foreground" }),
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
    return cssLiterals(input);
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

for (const consumer of consumers) {
  const dir = `${consumer.base ?? "apps/web"}/${consumer.app}`;
  test(`${consumer.app} follows Barrels source edits in both colour modes`, () => {
    if (consumer.base === "apps/pwa") {
      checkPhoneAliases(dir, consumer);
      return;
    }
    checkAliases(
      read(`${dir}/${consumer.stylesheet}`).replace(cssComment, ""),
      consumer
    );
  });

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
    light: ["surface", "rule", "muted", "bad"],
    // The existing dark phone ramp, including the two button/text pairs.
    dark: [
      "background",
      "surface",
      "rule",
      "text",
      "muted",
      "accent",
      "on-accent",
      "bad",
      "on-bad",
    ],
  };
  for (const [css, roles] of [
    [plainLight, approved.light],
    [plainDark, approved.dark],
  ]) {
    assert.deepEqual(
      cssLiterals(`{${css}}`)
        .map((literal) => literal.replace(hexDeclarationValue, ""))
        .sort(),
      roles.map((role) => `--color-pwa-${role}`).sort()
    );
  }
  assert.equal(
    cssLiterals(plain).length,
    approved.light.length + approved.dark.length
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
