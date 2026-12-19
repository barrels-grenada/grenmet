// docs/env-reference.md is generated from the FastAPI settings classes and the
// apps' env modules (issue #2375). CI fails when a setting changes without a
// regeneration, and the parsers are pinned on small fixtures here.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  collectEnvironment,
  envModules,
  isSecretName,
  parseEnvModule,
  REFERENCE_PATH,
  REPO_ROOT,
  renderEnvReference,
} from "../docs/env-reference.mjs";

const EXTRACTOR = join(REPO_ROOT, "scripts/docs/env_settings.py");
const ALIAS_ERROR = /aliases are not supported/u;
const TS_SOURCE = /\.tsx?$/u;
const TS_TEST = /\.test\.tsx?$/u;
// One or more spaces: the generated table is padded like Biome formats it.
const REFERENCE_ROW = /^\| `([A-Z][A-Z0-9_]*)` +\|/gmu;

function writeTree(files) {
  const root = mkdtempSync(join(tmpdir(), "env-reference-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function extract(root) {
  return JSON.parse(
    execFileSync("python3", ["-I", EXTRACTOR, root], { encoding: "utf8" })
  );
}

const RENDER_ENV = [
  'REQUIRED_SECRETS = ["SECRET_KEY", "PAYLOAD_SECRET"]',
  'REQUIRED_SECRETS += [f"{domain}_DB_PASSWORD" for domain in ["WXWATCH", "CMS"]]',
  "",
].join("\n");

test("docs/env-reference.md is current", () => {
  const committed = readFileSync(join(REPO_ROOT, REFERENCE_PATH), "utf8");
  assert.equal(
    committed,
    renderEnvReference(collectEnvironment(REPO_ROOT)),
    `${REFERENCE_PATH} is out of date. Run: node scripts/docs/env-reference.mjs`
  );
});

test("docs/env.md names every variable the code reads (#2375)", () => {
  const reference = readFileSync(join(REPO_ROOT, REFERENCE_PATH), "utf8");
  const guide = readFileSync(join(REPO_ROOT, "docs/env.md"), "utf8");
  const names = [...reference.matchAll(REFERENCE_ROW)].map((match) => match[1]);
  assert.ok(names.includes("MONITORING_CLIENT_ERROR_FORWARD_PER_HOUR"));
  const undocumented = names.filter(
    (name) => !new RegExp(`\\b${name}\\b`, "u").test(guide)
  );
  assert.deepEqual(
    undocumented,
    [],
    "Describe these in docs/env.md (what they do, who sets them)"
  );
});

test("pydantic settings: prefix, defaults, secrets and required fields", () => {
  const root = writeTree({
    "apps/api/fastapi/src/config.py": [
      "from pydantic import Field, SecretStr",
      "from pydantic_settings import BaseSettings, SettingsConfigDict",
      "class Settings(BaseSettings):",
      "    model_config = SettingsConfigDict(env_file='.env.local')",
      "    PROJECT_NAME: str",
      "    POOL: int = Field(default=5, ge=1)",
      "    HOSTS: list[str] = []",
      "    PEPPER: str = ''",
      "    def _check(self):",
      "        self._validate_secret_strength('PEPPER', self.PEPPER)",
      "",
    ].join("\n"),
    "apps/api/fastapi/src/demo/config.py": [
      "import os",
      "from pydantic import SecretStr",
      "from pydantic_settings import BaseSettings, SettingsConfigDict",
      "class DemoConfig(BaseSettings):",
      "    model_config = SettingsConfigDict(env_prefix='DEMO_')",
      "    API_KEY: SecretStr | None = None",
      "    ENABLED: bool = False",
      "LEVEL = os.getenv('DEMO_LOG_LEVEL', 'INFO')",
      "",
    ].join("\n"),
    "scripts/production/render-env.py": RENDER_ENV,
  });
  try {
    const data = extract(root);
    const byName = Object.fromEntries(
      data.settings.map((row) => [row.name, row])
    );
    assert.deepEqual(Object.keys(byName).sort(), [
      "DEMO_API_KEY",
      "DEMO_ENABLED",
      "DEMO_LOG_LEVEL",
      "HOSTS",
      "PEPPER",
      "POOL",
      "PROJECT_NAME",
    ]);
    assert.equal(byName.PROJECT_NAME.required, true);
    assert.equal(byName.POOL.default, "5");
    assert.equal(byName.HOSTS.default, "[]");
    assert.equal(byName.PEPPER.default, '""');
    assert.equal(byName.DEMO_API_KEY.secret_type, true);
    assert.equal(byName.DEMO_API_KEY.default, "unset");
    assert.equal(byName.DEMO_ENABLED.default, "false");
    assert.equal(byName.DEMO_LOG_LEVEL.default, '"INFO"');
    assert.equal(byName.DEMO_ENABLED.reader, "demo");
    assert.equal(byName.POOL.reader, "settings");
    assert.deepEqual(data.startup_required, ["PEPPER"]);
    assert.deepEqual(data.deploy_required, [
      "SECRET_KEY",
      "PAYLOAD_SECRET",
      "WXWATCH_DB_PASSWORD",
      "CMS_DB_PASSWORD",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an aliased setting fails loudly instead of documenting a wrong name", () => {
  const root = writeTree({
    "apps/api/fastapi/src/config.py": [
      "from pydantic import Field",
      "from pydantic_settings import BaseSettings",
      "class Settings(BaseSettings):",
      "    URL: str = Field(default='', validation_alias='OTHER_URL')",
      "",
    ].join("\n"),
    "scripts/production/render-env.py": RENDER_ENV,
  });
  try {
    const result = spawnSync("python3", ["-I", EXTRACTOR, root], {
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, ALIAS_ERROR);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("createEnv schemas: required, optional, defaults and direct reads", () => {
  const source = `
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
// process.env.IN_A_COMMENT is not a read.
export const media = process.env.MEDIA_DIR || "media";
export const env = createEnv({
  server: {
    // A comment with a colon: and a brace {
    PAYLOAD_SECRET: z.string().min(32),
    HOPS: z.preprocess(
      (value) => value || undefined,
      z.coerce.number().int().min(1).max(5).default(1)
    ),
    GA: z.string().regex(/^(G-[A-Z0-9]+)?$/u).optional().default(""),
    SHARED: sharedSchema,
    URL: z.string().url().optional(),
  },
  client: {
    NEXT_PUBLIC_SITE_URL: z.string().url().default("http://localhost:3003"),
  },
  runtimeEnv: {
    PAYLOAD_SECRET: process.env.PAYLOAD_SECRET,
  },
  skipValidation: process.env.SKIP_ENV_VALIDATION === "true",
});
`;
  const resolve = (name) =>
    name === "sharedSchema" ? "z.string().optional()" : null;
  const { usesCreateEnv, reads } = parseEnvModule(source, resolve);
  assert.equal(usesCreateEnv, true);
  const byName = Object.fromEntries(reads.map((read) => [read.name, read]));
  assert.deepEqual(Object.keys(byName).sort(), [
    "GA",
    "HOPS",
    "MEDIA_DIR",
    "NEXT_PUBLIC_SITE_URL",
    "PAYLOAD_SECRET",
    "SHARED",
    "SKIP_ENV_VALIDATION",
    "URL",
  ]);
  assert.deepEqual(byName.PAYLOAD_SECRET, {
    name: "PAYLOAD_SECRET",
    side: "server",
    required: true,
    default: null,
  });
  assert.equal(byName.HOPS.default, "1");
  assert.equal(byName.GA.default, '""');
  assert.equal(byName.SHARED.required, false);
  assert.equal(byName.URL.default, "unset");
  assert.equal(byName.NEXT_PUBLIC_SITE_URL.side, "client");
  assert.equal(byName.MEDIA_DIR.default, '"media"');
  assert.equal(byName.SKIP_ENV_VALIDATION.side, "direct");
});

test("secret names: server credentials yes, browser values and ids no", () => {
  for (const name of [
    "PAYLOAD_SECRET",
    "POSTGRES_PASSWORD",
    "EMAIL_HASH_PEPPER",
    "WXWATCH_INGEST_TOKEN",
    "AUTH_TOTP_ENCRYPTION_KEYS",
    "RESEND_API_KEY",
    "CMS_TEST_DATABASE_URL",
  ]) {
    assert.equal(isSecretName(name), true, name);
  }
  for (const name of [
    "NEXT_PUBLIC_POSTHOG_KEY",
    "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
    "WEBPUSH_VAPID_PUBLIC_KEY",
    "ACCESS_TOKEN_EXPIRE_MINUTES",
    "GOOGLE_CLIENT_ID",
    "SENTRY_DSN",
  ]) {
    assert.equal(isSecretName(name), false, name);
  }
});

test("the auth app has one env module (#2375)", () => {
  assert.deepEqual(envModules(REPO_ROOT, "apps/web/auth"), [
    "apps/web/auth/src/lib/env.ts",
  ]);
});

test("packages/auth reads the process environment only in its env helper", () => {
  const files = readdirSync(join(REPO_ROOT, "packages/auth/src"), {
    recursive: true,
  })
    .map((file) => `packages/auth/src/${file}`)
    .filter((file) => TS_SOURCE.test(file) && !TS_TEST.test(file))
    .sort();
  const readers = files.filter((file) =>
    readFileSync(join(REPO_ROOT, file), "utf8").includes("process.env")
  );
  assert.deepEqual(readers, ["packages/auth/src/server/env.ts"]);
});

test("a secret's default is never printed, even from a fallback literal", () => {
  const text = renderEnvReference({
    rows: [
      {
        name: "SHOP_API_SECRET",
        group: "web",
        reader: "shop",
        source: "apps/web/shop/src/env.ts",
        secret: true,
        required: false,
        default: '"abc-fallback"',
      },
    ],
    startupRequired: new Set(),
    deployRequired: new Set(),
  });
  assert.ok(text.includes("`SHOP_API_SECRET`"));
  assert.ok(!text.includes("abc-fallback"));
});

test("parse_source reads unparenthesised except tuples and keeps line numbers", () => {
  const script = [
    "import importlib.util, sys",
    `spec = importlib.util.spec_from_file_location("env_settings", ${JSON.stringify(EXTRACTOR)})`,
    "mod = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(mod)",
    'bare = "try:\\n    pass\\nexcept ValueError, TypeError:\\n    x = 1\\n"',
    'plain = "try:\\n    pass\\nexcept (ValueError, TypeError):\\n    x = 1\\n"',
    "for source in (bare, plain):",
    '    tree = mod.parse_source(source, "t.py")',
    "    assert tree.body[0].handlers[0].body[0].lineno == 4",
    "try:",
    '    mod.parse_source("try:\\n    pass\\nexcept A, B as e:\\n    pass\\n", "t.py")',
    "except SyntaxError:",
    '    print("raised")',
  ].join("\n");
  const output = execFileSync("python3", ["-I", "-c", script], {
    encoding: "utf8",
  });
  assert.equal(output.trim(), "raised");
});
