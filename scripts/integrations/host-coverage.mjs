// Is every address watched, documented and owned?
//
// Compares the Cloudflare host lists and the app folders with the service
// catalogue, and each service with host-coverage.json (its document and owner).
// The test beside this file fails on a problem. Run it by hand to also see what
// is still open: placeholder owners, addresses not watched yet, and exceptions
// past their end date. An old exception makes this command exit 1 but never
// fails the test, so a date alone can't stop a release.
// Run: node scripts/integrations/host-coverage.mjs

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readCatalogue } from "./catalogue.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ENVIRONMENTS = {
  production: { domain: "barrels.gd", extra: "extraProduction" },
  staging: { domain: "staging.barrels.gd", extra: "extraStaging" },
};
// App folders whose service has another id.
const SERVICE_OF_FOLDER = { carpark: "park" };
const QUOTED = /"([a-z0-9-]+)"/gu;
const COMMENT = /#.*$/gmu;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** The names in a Python tuple such as `PUBLIC_HOSTS = ("weather", ...)`. */
export function pythonHosts(source, name) {
  const start = source.indexOf(`${name} = (`);
  const end = source.indexOf("\nHOSTS_FILE", start);
  const nextTuple = source.indexOf("\nPRIVATE_HOSTS", start + 1);
  const stop = nextTuple === -1 ? end : Math.min(end, nextTuple);
  if (start === -1 || stop === -1)
    throw new Error(`${name} was not found in cloudflare_rulesets.py`);
  const names = source.slice(start, stop).replace(COMMENT, "").matchAll(QUOTED);
  return [...names].map((match) => match[1]);
}

export function readInputs() {
  const read = (path) => readFileSync(`${root}${path}`, "utf8");
  const rules = read("scripts/production/cloudflare_rulesets.py");
  const extra = JSON.parse(read("scripts/production/cloudflare-hosts.json"));
  const shared = [
    ...pythonHosts(rules, "PUBLIC_HOSTS"),
    ...pythonHosts(rules, "PRIVATE_HOSTS"),
  ];
  const folders = ["apps/web", "apps/pwa"].flatMap((parent) =>
    readdirSync(`${root}${parent}`, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          existsSync(`${root}${parent}/${entry.name}/package.json`)
      )
      .map((entry) => entry.name)
  );
  return {
    catalogue: readCatalogue(),
    coverage: JSON.parse(read("scripts/integrations/host-coverage.json")),
    documentExists: (path) => existsSync(`${root}${path}`),
    folders,
    hosts: Object.fromEntries(
      Object.entries(ENVIRONMENTS).map(([name, { extra: key }]) => [
        name,
        [...new Set([...shared, ...extra[key]])],
      ])
    ),
  };
}

function exceptionProblems(exceptions) {
  return exceptions
    .filter(
      ({ reason, until }) =>
        !reason || (until !== null && !ISO_DATE.test(until ?? ""))
    )
    .map(
      (entry) =>
        `${entry.service ?? `${entry.host} (${entry.environment})`}: an exception needs a reason and an end date (null when permanent)`
    );
}

function hostProblems({ catalogue, coverage, hosts }) {
  const problems = [];
  for (const [environment, { domain }] of Object.entries(ENVIRONMENTS)) {
    const watched = new Set(
      catalogue.services
        .map((service) => service.environments[environment].origin)
        .filter(Boolean)
        .map((origin) => new URL(origin).hostname)
    );
    const excused = new Set(
      coverage.hosts
        .filter((entry) => entry.environment === environment)
        .map((entry) => entry.host)
    );
    for (const host of hosts[environment]) {
      const inCatalogue = watched.has(`${host}.${domain}`);
      if (!(inCatalogue || excused.has(host)))
        problems.push(
          `${host}.${domain} is in the Cloudflare host list, but no service in the catalogue has this address`
        );
      if (inCatalogue && excused.has(host))
        problems.push(
          `${host}.${domain} is in the catalogue now: remove its exception`
        );
    }
    for (const host of excused)
      if (!hosts[environment].includes(host))
        problems.push(
          `${host}.${domain} has an exception but is not in the Cloudflare host list`
        );
  }
  return problems;
}

function serviceProblems({ catalogue, coverage, documentExists }) {
  const problems = [];
  const noDocument = new Set(
    coverage.exceptions
      .filter((entry) => entry.missing === "document")
      .map((entry) => entry.service)
  );
  for (const { id, environments } of catalogue.services) {
    const entry = coverage.services[id];
    if (!entry) {
      problems.push(`${id} has no entry in host-coverage.json`);
      continue;
    }
    if (!entry.owner) problems.push(`${id} has no owner`);
    if (entry.document && !documentExists(entry.document))
      problems.push(`${id}: ${entry.document} does not exist`);
    if (!(entry.document || noDocument.has(id)))
      problems.push(`${id} has no document`);
    if (entry.document && noDocument.has(id))
      problems.push(`${id} has a document now: remove its exception`);
    const { sentry } = environments.production;
    if (sentry.status === "unconfigured" && !sentry.reason)
      problems.push(`${id} has no error reporting and no reason`);
  }
  return problems;
}

/** Every gap that must be closed or given a reason. Empty means complete. */
export function coverageProblems(inputs) {
  const { catalogue, coverage, folders } = inputs;
  const ids = new Set(catalogue.services.map((service) => service.id));
  return [
    ...hostProblems(inputs),
    ...folders
      .map((folder) => SERVICE_OF_FOLDER[folder] ?? folder)
      .filter((id) => !ids.has(id))
      .map((id) => `${id} has an app folder but no service in the catalogue`),
    ...serviceProblems(inputs),
    ...[
      ...Object.keys(coverage.services),
      ...coverage.exceptions.map((entry) => entry.service),
    ]
      .filter((id) => !ids.has(id))
      .map((id) => `${id} is in host-coverage.json but not in the catalogue`),
    ...exceptionProblems([...coverage.exceptions, ...coverage.hosts]),
  ];
}

/** What is allowed for now. `expired` lists exceptions past their end date. */
export function openPoints({ catalogue, coverage }, today) {
  const dated = [...coverage.exceptions, ...coverage.hosts].filter(
    (entry) => entry.until
  );
  const label = (entry) =>
    `${entry.service ?? `${entry.host} (${entry.environment})`}: ${entry.reason} Until ${entry.until}.`;
  return {
    expired: dated.filter((entry) => entry.until < today).map(label),
    open: dated.filter((entry) => entry.until >= today).map(label),
    placeholderOwners: Object.entries(coverage.services)
      .filter(([, entry]) => entry.owner === "placeholder")
      .map(([id]) => id),
    unreported: catalogue.services
      .filter(
        ({ environments }) =>
          environments.production.sentry.status === "unconfigured"
      )
      .map(({ id }) => id),
    unwatched: catalogue.services.flatMap(({ id, environments }) =>
      Object.keys(ENVIRONMENTS)
        .filter(
          (name) =>
            environments[name].origin &&
            environments[name].deployment === "pending"
        )
        .map((name) => `${id} (${name})`)
    ),
  };
}

function main() {
  const inputs = readInputs();
  const problems = coverageProblems(inputs);
  const points = openPoints(inputs, new Date().toISOString().slice(0, 10));
  const print = (title, lines) =>
    process.stdout.write(
      `${title}: ${lines.length}\n${lines.map((line) => `  - ${line}\n`).join("")}`
    );
  print("Problems", problems);
  print("Exceptions past their end date", points.expired);
  print("Exceptions still running", points.open);
  print("Addresses not watched yet", points.unwatched);
  print("Services without error reporting", points.unreported);
  print("Services with a placeholder owner", points.placeholderOwners);
  process.exitCode = problems.length || points.expired.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main();
