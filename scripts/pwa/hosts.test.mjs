// Shop Keeper, Salesbus and Janitor on their own hosts (#2697, #2891,
// ADR-0063, ADR-0073, ADR-0079).
//
// The apps are static exports on Cloudflare Pages, one project per
// environment, each built with its own API address. Nothing here deploys: the
// Pages projects, DNS records and redirect allowlist entries are owner steps.
// This test keeps the pieces in the repository agreeing with each other, so a
// renamed host or a dropped build step fails here and not on a phone.
//
// The API's side (CORS origins and headers) is tested in
// apps/api/fastapi/tests/test_browser_app_cors.py.
// Run: node --test scripts/pwa/hosts.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, "utf8");

const APPS = [
  { name: "shopkeeper", port: 3043, registry: "SHOPKEEPER_APP_URL" },
  { name: "salesbus", port: 3030, registry: "SALESBUS_APP_URL" },
  { name: "janitor", port: 3061, registry: "JANITOR_APP_URL" },
];
const ENVIRONMENTS = [
  { name: "staging", domain: "staging.barrels.gd", branch: "staging" },
  { name: "production", domain: "barrels.gd", branch: "main" },
];
const PRODUCTION_API = "https://api.barrels.gd";

const STATIC_EXPORT = /output: "export"/u;
const FINISHES_EXPORT =
  /next build && pwa-kit-pages-headers && pwa-kit-staging-gate( && pwa-kit-service-worker)?$/u;
const CONNECT_SRC = /connect-src 'self'((?: https:\/\/[^\s;]+)+);/u;
const OBJECT_STORE = "https://nyc3.digitaloceanspaces.com";
const SERVICE_KEY = /^ {2}([a-z0-9-]+):$/gmu;
const ENV_LIST_SEPARATOR = /[=,]/u;

const catalogue = JSON.parse(
  read("packages/ui/src/lib/service-catalogue.json")
);
const compose = read("infra/docker/docker-compose.deploy.yml");
const deployment = read("docs/deployment.md");
const ports = read("docs/ports.md");

/** The row of an app's Pages project in docs/deployment.md, for one environment. */
function projectRow(app, environment) {
  const project =
    environment.name === "production"
      ? `barrels-${app.name}`
      : `barrels-${app.name}-staging`;
  const row = deployment
    .split("\n")
    .find((line) => line.startsWith(`| \`${project}\` |`));
  assert.ok(row, `docs/deployment.md has no row for Pages project ${project}`);
  return row;
}

for (const app of APPS) {
  const dir = `apps/pwa/${app.name}`;
  const pkg = JSON.parse(read(`${dir}/package.json`));

  test(`${app.name}: a static export whose build writes its own API into the headers`, () => {
    assert.match(read(`${dir}/next.config.ts`), STATIC_EXPORT);
    assert.match(pkg.scripts.build, FINISHES_EXPORT);
    assert.ok(
      pkg.dependencies["@barrelsgd/pwa-kit"],
      "the command is the kit's"
    );
    const kit = JSON.parse(read("packages/pwa-kit/package.json"));
    assert.equal(
      kit.bin["pwa-kit-pages-headers"],
      "./scripts/pages-headers.mjs"
    );
    // The committed policy allows production only; staging is written at build.
    const policy = read(`${dir}/public/_headers`).match(CONNECT_SRC);
    // Janitor also uploads photos to the object store; no other app needs it.
    const expected =
      app.name === "janitor"
        ? [PRODUCTION_API, OBJECT_STORE]
        : [PRODUCTION_API];
    assert.deepEqual(policy?.[1].trim().split(" "), expected);
  });

  test(`${app.name}: one address per environment, the same in every list`, () => {
    const service = catalogue.services.find((entry) => entry.id === app.name);
    assert.ok(
      service,
      "missing from the service catalogue (monitoring probes)"
    );
    assert.equal(service.platform, "cloudflare-pages");
    assert.equal(
      service.environments.development.origin,
      `http://localhost:${app.port}`
    );
    assert.ok(pkg.scripts.dev.includes(`--port ${app.port}`));
    // The API registry address follows the environment's base domain.
    assert.ok(
      compose.includes(`${app.registry}: https://${app.name}.\${BASE_DOMAIN}`),
      `${app.registry} must be https://${app.name}.\${BASE_DOMAIN} in the api service`
    );
    for (const environment of ENVIRONMENTS) {
      const origin = `https://${app.name}.${environment.domain}`;
      assert.equal(service.environments[environment.name].origin, origin);
      const cors = read(`infra/docker/${environment.name}.env`)
        .split("\n")
        .find((line) => line.startsWith("BACKEND_CORS_ORIGINS="));
      assert.ok(
        cors?.split(ENV_LIST_SEPARATOR).includes(origin),
        `${origin} not in CORS`
      );
      const cells = projectRow(app, environment).split("|");
      assert.equal(
        cells[5].trim(),
        origin,
        "custom domain in docs/deployment.md"
      );
    }
    assert.ok(ports.includes(`\`${app.name}.barrels.gd\``));
  });

  test(`${app.name}: served by Cloudflare Pages, never by a container`, () => {
    const services = [...compose.matchAll(SERVICE_KEY)].map(
      (match) => match[1]
    );
    assert.ok(services.includes("api"), "compose services were not read");
    assert.ok(!services.includes(`web-${app.name}`));
    assert.ok(!services.includes(app.name));
    // The edge router for hosts with no app must not claim the host either.
    assert.ok(!compose.includes(`Host(\`${app.name}.\${BASE_DOMAIN}\`)`));
  });

  test(`${app.name}: the runbook names each Pages project with its branch and API`, () => {
    for (const environment of ENVIRONMENTS) {
      const row = projectRow(app, environment);
      // Project, branch, output directory, API address, custom domain, status.
      const cells = row.split("|").map((cell) => cell.trim());
      assert.equal(cells[2], `\`${environment.branch}\``, row);
      assert.equal(cells[3], `\`apps/pwa/${app.name}/out\``, row);
      assert.equal(cells[4], `\`https://api.${environment.domain}\``, row);
      assert.equal(cells[5], `https://${app.name}.${environment.domain}`, row);
    }
  });

  test(`${app.name}: its probes stay off until its hosts are live`, () => {
    // `pending` makes scripts/monitoring/probe.py skip the host, so a probe
    // never fails on a host that still redirects to the homepage. The Status
    // cell of the project's row and the catalogue change together at launch.
    const service = catalogue.services.find((entry) => entry.id === app.name);
    for (const environment of ENVIRONMENTS) {
      const status = projectRow(app, environment).split("|").at(-2).trim();
      assert.equal(
        service.environments[environment.name].deployment !== "pending",
        status.startsWith("Live"),
        `${app.name}/${environment.name}: set deployment to "unverified" in the service catalogue in the same change that records the host as Live in docs/deployment.md, and not before`
      );
    }
  });
}
