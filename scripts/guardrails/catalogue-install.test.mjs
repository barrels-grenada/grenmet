// The catalogue's install values against the PWAs on disk (#2607).
//
// packages/ui/src/lib/app-catalogue.ts says which apps install to a phone
// (install: "pwa") and gives each its display name and public address. The PWA
// under apps/pwa/<app> says the same thing again in its web manifest and its
// Pages headers, and scripts/pwa/hosts.test.mjs ties its hosts to the service
// catalogue. This test checks the two sides agree, per app and per field, so a
// renamed app or a flipped install value fails here and not on a phone.
// Read as text on purpose: no build, no dependency.
// Run: node --test scripts/guardrails/catalogue-install.test.mjs

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseDetails } from "./app-waitlist-parity.test.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(`${repo}${path}`, "utf8");

// PWA directory -> catalogue id. Only shopkeeper differs (the registry key).
const CATALOGUE_ID = new Map([["shopkeeper", "shop-keeper"]]);
// Phone apps that stay out of the public catalogue on purpose, each with its
// reason. They may also lack a public address in the service catalogue. Manifest,
// icons and headers are still checked; delete the line when the app is listed.
const UNLISTED = new Map([
  [
    "bus",
    "for airport staff only, given out by the office; not listed on barrels.gd (owner, 24 December 2026)",
  ],
  [
    "carpark",
    "for airport staff only; visitors see the car parks on the airport website; not listed on barrels.gd (owner, 27 December 2026)",
  ],
]);
const NAME_FIELD = /\bname: "([^"]+)"/u;
const START_URL_FIELD = /start_url: "([^"]+)"/u;
const DISPLAY_FIELD = /display: "([^"]+)"/u;
const ICON_SRC = /src: "([^"]+)"/gu;
const URL_FIELD = /url: "([^"]+)"/u;
const PRINTIX_INSTALL = /(printix: \{[^}]*?install: )"pwa"/su;
const CONNECT_SRC = /connect-src 'self'((?: https:\/\/[^\s;]+)+);/u;
// Janitor's photo upload goes to the object store (presigned PUT, #2893); no
// other PWA may name an origin besides the API.
const OBJECT_STORE = "https://nyc3.digitaloceanspaces.com";
const ENTRY_BLOCK = (id) =>
  new RegExp(`^ {2}"?${id}"?: \\{$(.*?)^ {2}\\},?$`, "msu");

/** The manifest of one PWA: a JSON file (Vite) or a manifest.ts (Next). */
export function readManifest(dir, files) {
  const json = files[`${dir}/public/manifest.webmanifest`];
  if (json !== undefined) {
    const m = JSON.parse(json);
    return {
      name: m.name,
      startUrl: m.start_url,
      display: m.display,
      icons: (m.icons ?? []).map((icon) => icon.src),
    };
  }
  const ts = files[`${dir}/src/app/manifest.ts`];
  if (ts === undefined) return;
  return {
    name: NAME_FIELD.exec(ts)?.[1],
    startUrl: START_URL_FIELD.exec(ts)?.[1],
    display: DISPLAY_FIELD.exec(ts)?.[1],
    icons: [...ts.matchAll(ICON_SRC)].map((m) => m[1]),
  };
}

/**
 * Every mismatch between the catalogue and the PWAs. `files` maps a repo path
 * to its text for the files that exist; `appDirs` lists the directories under
 * apps/pwa. An empty list means they agree.
 */
export function installProblems({
  catalogueTs,
  serviceCatalogue,
  appDirs,
  files,
  unlisted = UNLISTED,
}) {
  const problems = [];
  const details = parseDetails(catalogueTs);
  for (const app of appDirs) {
    const dir = `apps/pwa/${app}`;
    const id = CATALOGUE_ID.get(app) ?? app;
    const entry = details.get(id);
    const manifest = readManifest(dir, files);
    const where = `${app} (catalogue id ${id})`;
    if (!(entry || unlisted.has(app))) {
      problems.push(`${where}: apps/pwa/${app} has no catalogue entry`);
      continue;
    }
    if (entry && unlisted.has(app)) {
      problems.push(`${where}: is unlisted but has a catalogue entry`);
    }
    if (!manifest) {
      problems.push(
        `${where}: no web manifest on disk, so install must not be "pwa"`
      );
      if (entry?.install === "pwa") {
        problems.push(`${where}: install is "pwa" but the manifest is missing`);
      }
      continue;
    }
    if (entry && entry.install !== "pwa") {
      problems.push(
        `${where}: install is "${entry.install}" but ${dir} has a web manifest; business apps push installing, so it must be "pwa"`
      );
    }
    const name = NAME_FIELD.exec(
      ENTRY_BLOCK(id).exec(catalogueTs)?.[1] ?? ""
    )?.[1];
    if (entry && manifest.name !== name) {
      problems.push(
        `${where}: display name is "${name}" in the catalogue but "${manifest.name}" in the manifest`
      );
    }
    if (manifest.startUrl !== "/") {
      problems.push(
        `${where}: manifest start_url is "${manifest.startUrl}", must be "/" (the app owns its host)`
      );
    }
    if (manifest.display !== "standalone") {
      problems.push(
        `${where}: manifest display is "${manifest.display}", must be "standalone"`
      );
    }
    for (const icon of manifest.icons) {
      if (!files[`${dir}/public${icon}`]) {
        problems.push(
          `${where}: manifest icon ${icon} is not in ${dir}/public`
        );
      }
    }
    if (manifest.icons.length < 2) {
      problems.push(
        `${where}: manifest lists ${manifest.icons.length} icons, needs 192 and 512`
      );
    }

    // Host: the public address in the catalogue is the service catalogue's
    // production origin, which hosts.test.mjs ties to Pages and CORS.
    const service = serviceCatalogue.services.find((s) => s.id === app);
    const origin = service?.environments.production.origin;
    if (!(service || unlisted.has(app))) {
      problems.push(`${where}: no service catalogue entry with id ${app}`);
    }
    const url = URL_FIELD.exec(
      ENTRY_BLOCK(id).exec(catalogueTs)?.[1] ?? ""
    )?.[1];
    if (url !== undefined && origin !== undefined && url !== origin) {
      problems.push(
        `${where}: catalogue url is ${url} but the service catalogue host is ${origin}`
      );
    }

    // Pages headers: the manifest must be allowed and the app must name the
    // production API.
    const headers = files[`${dir}/public/_headers`];
    if (headers === undefined) {
      problems.push(`${where}: no ${dir}/public/_headers for Cloudflare Pages`);
    } else {
      if (!headers.includes("manifest-src 'self'")) {
        problems.push(`${where}: _headers does not allow manifest-src 'self'`);
      }
      const origins = CONNECT_SRC.exec(headers)?.[1]?.trim().split(" ") ?? [];
      if (origins[0] !== "https://api.barrels.gd") {
        problems.push(
          `${where}: _headers connect-src must be the production API https://api.barrels.gd`
        );
      }
      const extra = origins.slice(1);
      const allowed = id === "janitor" ? [OBJECT_STORE] : [];
      if (JSON.stringify(extra) !== JSON.stringify(allowed)) {
        problems.push(
          `${where}: _headers connect-src may name only the API${allowed.length > 0 ? ` and ${allowed.join(", ")}` : ""}`
        );
      }
    }
  }
  return problems;
}

function realSources() {
  const appDirs = readdirSync(`${repo}apps/pwa`, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const files = {};
  for (const app of appDirs) {
    const dir = `apps/pwa/${app}`;
    for (const file of [
      "public/manifest.webmanifest",
      "src/app/manifest.ts",
      "public/_headers",
    ]) {
      if (existsSync(`${repo}${dir}/${file}`))
        files[`${dir}/${file}`] = read(`${dir}/${file}`);
    }
    for (const icon of [
      "icon-192.png",
      "icon-512.png",
      "icon-maskable-512.png",
    ]) {
      if (existsSync(`${repo}${dir}/public/icons/${icon}`))
        files[`${dir}/public/icons/${icon}`] = "png";
    }
  }
  return {
    catalogueTs: read("packages/ui/src/lib/app-catalogue.ts"),
    serviceCatalogue: JSON.parse(
      read("packages/ui/src/lib/service-catalogue.json")
    ),
    appDirs,
    files,
  };
}

test("the real tree: catalogue install values match the PWAs on disk", () => {
  const sources = realSources();
  assert.ok(sources.appDirs.length >= 3, "apps/pwa was not read");
  assert.deepEqual(installProblems(sources), []);
});

const FIXTURES = [
  {
    name: "a PWA with a manifest but install open",
    edit: (s) => ({
      ...s,
      catalogueTs: s.catalogueTs.replace(PRINTIX_INSTALL, '$1"open"'),
    }),
    expect:
      /printix .*install is "open" but apps\/pwa\/printix has a web manifest/u,
  },
  {
    name: "a renamed display name",
    edit: (s) => ({
      ...s,
      catalogueTs: s.catalogueTs.replace(
        'name: "Salesbus"',
        'name: "Sales Bus"'
      ),
    }),
    expect:
      /salesbus .*display name is "Sales Bus" in the catalogue but "Salesbus"/u,
  },
  {
    name: "a catalogue url on another host",
    edit: (s) => ({
      ...s,
      catalogueTs: s.catalogueTs.replace(
        "https://scan.barrels.gd",
        "https://printix.barrels.gd"
      ),
    }),
    expect: /printix .*catalogue url is https:\/\/printix\.barrels\.gd/u,
  },
  {
    name: "a manifest start_url off the root",
    edit: (s) => {
      const path = "apps/pwa/printix/public/manifest.webmanifest";
      return {
        ...s,
        files: {
          ...s.files,
          [path]: s.files[path].replace(
            '"start_url": "/"',
            '"start_url": "/app"'
          ),
        },
      };
    },
    expect: /printix .*start_url is "\/app"/u,
  },
  {
    name: "a missing icon file",
    edit: (s) => {
      const files = { ...s.files };
      files["apps/pwa/shopkeeper/public/icons/icon-512.png"] = undefined;
      return { ...s, files };
    },
    expect: /shopkeeper .*icon \/icons\/icon-512\.png is not in/u,
  },
  {
    name: "a PWA other than Janitor that names the object store",
    edit: (s) => {
      const path = "apps/pwa/shopkeeper/public/_headers";
      return {
        ...s,
        files: {
          ...s.files,
          [path]: s.files[path].replace(
            "https://api.barrels.gd",
            "https://api.barrels.gd https://nyc3.digitaloceanspaces.com"
          ),
        },
      };
    },
    expect: /shopkeeper .*connect-src may name only the API/u,
  },
  {
    name: "a headers file that names another API",
    edit: (s) => {
      const path = "apps/pwa/shopkeeper/public/_headers";
      return {
        ...s,
        files: {
          ...s.files,
          [path]: s.files[path].replace(
            "https://api.barrels.gd",
            "https://api.staging.barrels.gd"
          ),
        },
      };
    },
    expect: /shopkeeper .*connect-src must be the production API/u,
  },
  {
    name: "a host missing from the service catalogue",
    edit: (s) => ({
      ...s,
      serviceCatalogue: {
        services: s.serviceCatalogue.services.filter(
          (x) => x.id !== "salesbus"
        ),
      },
    }),
    expect: /salesbus .*no service catalogue entry/u,
  },
  {
    name: "a PWA app with no catalogue entry",
    edit: (s) => ({ ...s, appDirs: [...s.appDirs, "newapp"] }),
    expect: /newapp .*has no catalogue entry/u,
  },
  {
    name: "an unlisted app that has a catalogue entry",
    edit: (s) => ({ ...s, unlisted: new Map([["printix", "a reason"]]) }),
    expect: /printix .*is unlisted but has a catalogue entry/u,
  },
  {
    name: "an unlisted app whose headers name another API",
    edit: (s) => {
      const path = "apps/pwa/bus/public/_headers";
      return {
        ...s,
        files: {
          ...s.files,
          [path]: s.files[path].replace(
            "https://api.barrels.gd",
            "https://api.staging.barrels.gd"
          ),
        },
      };
    },
    expect: /bus .*connect-src must be the production API/u,
  },
];

for (const fixture of FIXTURES) {
  test(`fixture: ${fixture.name} fails the install check`, () => {
    const sources = realSources();
    const edited = fixture.edit(sources);
    assert.notDeepEqual(edited, sources, "the fixture edit did not apply");
    const problems = installProblems(edited);
    assert.ok(
      problems.some((p) => fixture.expect.test(p)),
      `expected ${fixture.expect} in ${JSON.stringify(problems)}`
    );
  });
}
