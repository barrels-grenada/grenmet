import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Every shared file that has to name a product, as one list used both ways:
// new-product.mjs adds each block, remove-product.mjs takes out exactly the same
// text. A block that somebody has edited since is left alone and reported.

const API = "apps/api/fastapi";

/** Index of the line that starts with `text`, searched after `from`. */
function lineAt(source, text, from = 0) {
  const index = source.startsWith(text, from)
    ? from
    : source.indexOf(`\n${text}`, from) + 1;
  return index > 0 || source.startsWith(text, from) ? index : -1;
}

const before =
  (anchor, after = "") =>
  (source) => {
    const from = after ? source.indexOf(after) : 0;
    return from < 0 ? -1 : lineAt(source, anchor, from);
  };

const below = (anchor) => (source) => {
  const start = lineAt(source, anchor);
  return start < 0 ? -1 : source.indexOf("\n", start) + 1;
};

/** Keeps an alphabetical run of one-line entries, never past its last line. */
const sorted = (start, end, line) => (source) => {
  const from = source.indexOf(start);
  if (from < 0) return -1;
  let index = source.indexOf("\n", from + start.length) + 1;
  const stop = lineAt(source, end, index);
  if (stop < 0) return -1;
  while (index < stop) {
    const next = source.indexOf("\n", index) + 1;
    // JSON has no comma after its last entry, so nothing is added below it.
    if (source.slice(index, next) > line || next >= stop) return index;
    index = next;
  }
  return index;
};

/** Just before the last `end` of the line that starts with `anchor`. */
const inLine = (anchor, end) => (source) => {
  const start = lineAt(source, anchor);
  if (start < 0) return -1;
  const stop = source.indexOf("\n", start);
  const index = source.lastIndexOf(end, stop);
  return index > start ? index : -1;
};

/** Where `, word` stands in the line that starts with `anchor`, whatever follows. */
const wordIn = (anchor, word) => (source) => {
  const start = lineAt(source, anchor);
  if (start < 0) return -1;
  const line = source.slice(start, source.indexOf("\n", start));
  const found = new RegExp(`, ${word}(?=,|\\.| \\|)`, "u").exec(line);
  return found ? start + found.index : -1;
};

/** The host label of the app's address (`https://park.barrels.gd` is `park`). */
export function hostLabel(site) {
  return new URL(site).hostname.split(".")[0];
}

/** `{ id, path, text, at }`: `at(source)` is where `text` goes, or -1. */
export function blocks(plan) {
  const { name, port, site, title } = plan;
  const setting = `${name.toUpperCase()}_APP_URL`;
  const host = hostLabel(site);
  const layer = `        "${name}",\n`;
  const tier = `  "${name}": "high",\n`;
  return [
    {
      id: "layer",
      path: `${API}/src/module_layers.py`,
      text: layer,
      at: sorted(
        "PRODUCT_MODULES: frozenset[str] = frozenset(\n    {",
        "    }",
        layer
      ),
    },
    {
      id: "tier",
      path: `${API}/module-tiers.json`,
      text: tier,
      at: sorted("{", "}", tier),
    },
    {
      id: "manifest",
      path: `${API}/src/domains.py`,
      text: `    *_product("src.${name}.register"),\n`,
      at: before(")", "DOMAINS: tuple[Domain, ...] = ("),
    },
    {
      id: "mounts",
      path: `${API}/src/domains.py`,
      text: `    "${name}.me",\n    "${name}.org",\n`,
      at: before(")", "MOUNT_ORDER: tuple[str, ...] = ("),
    },
    {
      id: "tag",
      path: `${API}/src/main.py`,
      text: `    {\n        "name": "${name}",\n        "description": "${title}: an organisation's own records (${name} entitlement, organisation-bound keys).",\n    },\n`,
      at: below("OPENAPI_TAGS = ["),
    },
    {
      id: "entitlement",
      path: `${API}/src/organisations/entitlements.py`,
      text: `    "${name}": "${title}",\n`,
      at: before("}", "PRODUCTS: dict[str, str] = {"),
    },
    {
      id: "no-api-key",
      path: `${API}/src/organisations/entitlements.py`,
      text: layer,
      at: before("    }", "NO_API_KEY_PRODUCTS: frozenset[str] = frozenset("),
    },
    {
      id: "app-return-address",
      path: `${API}/src/auth/apps.py`,
      text: `def _${name}_redirect_uris() -> tuple[str, ...]:\n    return _public_redirect_uris(auth_settings.${setting}, ${port})\n\n\n`,
      at: before("def _apps() -> "),
    },
    {
      id: "app",
      path: `${API}/src/auth/apps.py`,
      text: `    # ${title}: a phone app, a public client (PKCE, no secret, ADR-0086). No self
    # sign-up: an administrator gives the ${name}-member role. No sign-in method of its
    # own: people sign in at auth.barrels.gd, which also checks the current terms.
    ${name}_app = AppDefinition(
        key="${name}",
        label="${title}",
        url=auth_settings.${setting}.rstrip("/"),
        self_signup=False,
        default_role="${name}-member",
        google_redirect_uri="",
        methods=frozenset(),
        client_secret="",
        scope="app",
        public_client=True,
        redirect_uris=_${name}_redirect_uris(),
    )
`,
      at: before("    sites = ["),
    },
    {
      id: "app-list",
      path: `${API}/src/auth/apps.py`,
      text: `            ${name}_app,\n`,
      at: before("            *sites,"),
    },
    {
      id: "app-setting",
      path: `${API}/src/auth/config.py`,
      text: `    # ${title} (phone app, public client).\n    ${setting}: str = "${site}"\n`,
      at: below("    JANITOR_APP_URL: str"),
    },
    {
      id: "app-role",
      path: `${API}/src/auth/permissions.py`,
      text: `    # ${title} access. Not self-service; sign-in only.\n    "${name}-member": (\n        "${title}: sign in to the app; organisation roles are separate",\n        ("app.${name}.access",),\n    ),\n`,
      at: before('    "bookings-member": ('),
    },
    {
      id: "app-pin",
      path: `${API}/tests/auth/test_public_client_email_code_switch.py`,
      text: `    "${name}",\n`,
      at: before(")", "FRONT_DOOR_APPS: tuple[str, ...] = ("),
    },
    {
      id: "reserved-name",
      path: `${API}/src/utils/reserved_names.py`,
      text: `        "${host}",\n`,
      at: before("        # Reserved sector products"),
      unless: `        "${host}",\n`,
    },
    {
      id: "reserved-name-doc",
      path: "docs/ports.md",
      text: `, ${host}`,
      at: inLine("- **Product and client hosts:**", "."),
      ours: wordIn("- **Product and client hosts:**", host),
      unless: new RegExp(`^- \\*\\*.*:\\*\\*.* ${host}[,.]`, "mu"),
    },
    {
      id: "front-door",
      path: "apps/web/auth/src/components/front-door-apps.tsx",
      text: `  ${name}: {\n    colour: "bg-info text-info-foreground",\n    continueAs: true,\n    icon: Sparkles,\n    label: "${title}",\n    listed: false,\n  },\n`,
      at: before("  ticketing: {"),
    },
    {
      id: "contract-sweep",
      path: "scripts/monitoring/contract-checks.json",
      text: ["me/organisations", "org/overview"]
        .map(
          (route) =>
            `      {\n        "path": "/api/v1/${name}/${route}",\n        "reason": "new product, not reviewed for the nightly sweep yet"\n      },\n`
        )
        .join(""),
      at: below('    "skip": ['),
    },
    {
      id: "instruction-map",
      path: "AGENTS.md",
      text: `, ${name}`,
      at: inLine("| `apps/api/fastapi/src/<domain>/AGENTS.md` |", " |"),
      ours: wordIn("| `apps/api/fastapi/src/<domain>/AGENTS.md` |", name),
    },
    {
      id: "readme",
      path: "README.md",
      text: `│       ├── ${`${name}/`.padEnd(20)}# ${title}\n`,
      at: before("│       ├── printix/"),
    },
    {
      id: "env-doc",
      path: "docs/env.md",
      text: `| \`${setting}\` | Public URL of ${title} (\`${new URL(site).host}\`; phone app, no client secret, role \`${name}-member\`). Default \`${site}\`. |\n`,
      at: below("| `JANITOR_APP_URL` | Public URL"),
    },
    {
      id: "portfolio",
      path: "docs/portfolio/repository-delivery-map.md",
      text: `| \`apps/pwa/${name}\` | ${title} phone app on \`apps/api/fastapi/src/${name}\` | Started (sign-in and an empty first screen); not deployed | \`${new URL(site).host}\`, port ${port} |\n`,
      at: below("| `apps/pwa/janitor` |"),
    },
  ];
}

const has = (source, wanted) =>
  typeof wanted === "string" ? source.includes(wanted) : wanted.test(source);

/**
 * The shared files with the product added, checked in full before anything is
 * written. `skipped` names the blocks another line already covered. `edited` holds
 * files that are changed already but not written yet.
 */
export function added(plan, edited = new Map()) {
  const files = new Map(edited);
  const skipped = [];
  for (const block of blocks(plan)) {
    const source =
      files.get(block.path) ??
      readFileSync(join(plan.root, block.path), "utf8");
    if (block.unless && has(source, block.unless)) {
      skipped.push(block.id);
      continue;
    }
    const index = block.at(source);
    if (index < 0) {
      throw new Error(`${block.path}: found no place for "${block.id}"`);
    }
    files.set(
      block.path,
      source.slice(0, index) + block.text + source.slice(index)
    );
  }
  return { files, skipped };
}

/** The shared files without the product, and the blocks no longer as added. */
export function removed(plan, skipped, edited = new Map()) {
  const files = new Map(edited);
  const changed = [];
  // Last first, so a block is looked for in the file as it was after adding it.
  for (const block of blocks(plan).reverse()) {
    if (skipped.includes(block.id)) continue;
    const source =
      files.get(block.path) ??
      readFileSync(join(plan.root, block.path), "utf8");
    const index = find(source, block);
    if (index < 0) {
      changed.push(`${block.path} (${block.id})`);
      continue;
    }
    files.set(
      block.path,
      source.slice(0, index) + source.slice(index + block.text.length)
    );
  }
  return { files, changed };
}

/**
 * Where the block stands. The same short text can occur twice in a file (a name in
 * two lists), so it must be the one whose removal lets `at` find that place again.
 */
function find(source, block) {
  let index = source.indexOf(block.text);
  let only = -1;
  let count = 0;
  while (index >= 0) {
    const without =
      source.slice(0, index) + source.slice(index + block.text.length);
    // Whole lines only: a line that was commented out would leave its mark behind.
    if (
      !block.text.endsWith("\n") ||
      index === 0 ||
      source[index - 1] === "\n"
    ) {
      if (block.at(without) === index) return index;
      only = index;
      count += 1;
    }
    index = source.indexOf(block.text, index + 1);
  }
  // Later products may have moved the place; a single occurrence is still ours.
  if (count === 1 && block.text.includes("\n")) return only;
  return block.ours ? block.ours(source) : -1;
}

export function write(root, files) {
  for (const [path, contents] of files) {
    writeFileSync(join(root, path), contents);
  }
}
