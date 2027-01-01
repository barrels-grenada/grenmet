import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readCatalogue } from "./catalogue.mjs";

const root = new URL("../../", import.meta.url);
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
// App folders whose service has another id.
const SERVICE_OF_FOLDER = { carpark: "park" };
const DOC_PATH = /^docs\/(?:[\w-]+\/)*[\w-]+\.md$/u;

export function readInputs() {
  const source = [
    "import json",
    "from cloudflare_rulesets import base_domain, edge_hosts",
    "names = ('production', 'staging')",
    "print(json.dumps({env: [f'{host}.{base_domain(env)}' for host in edge_hosts(env)] for env in names}))",
  ].join("\n");
  const hosts = JSON.parse(
    execFileSync("python3", ["-B", "-c", source], {
      cwd: fileURLToPath(new URL("scripts/production/", root)),
      encoding: "utf8",
    })
  );
  const folders = ["apps/web/", "apps/pwa/"].flatMap((parent) =>
    readdirSync(new URL(parent, root))
      .filter((name) =>
        existsSync(new URL(`${parent}${name}/package.json`, root))
      )
      .map((name) => SERVICE_OF_FOLDER[name] ?? name)
  );
  return {
    folders,
    catalogue: readCatalogue(),
    coverage: JSON.parse(
      readFileSync(new URL("./host-coverage.json", import.meta.url), "utf8")
    ),
    hosts,
    documentExists: (path) =>
      statSync(new URL(path, root), { throwIfNoEntry: false })?.isFile(),
  };
}

function exceptionProblem({ reason, until }, today) {
  const at = DATE.test(until ?? "") ? Date.parse(until) : Number.NaN;
  if (
    !reason?.trim() ||
    (until !== null &&
      (Number.isNaN(at) || !new Date(at).toISOString().startsWith(until)))
  )
    return "exception needs a reason and a real end date (null when permanent)";
  return until !== null && until < today ? `exception expired on ${until}` : "";
}

function hostCoverage({ catalogue, hosts, coverage: { hostExceptions } }) {
  const problems = [];
  const foundHosts = new Set();
  const foundServices = new Set();
  for (const [environment, addresses] of Object.entries(hosts)) {
    const byHost = new Map();
    for (const service of catalogue.services) {
      const origin = service.environments[environment].origin;
      if (origin) byHost.set(new URL(origin).hostname, service);
    }
    for (const address of addresses) {
      foundHosts.add(address);
      const service = byHost.get(address);
      if (service) foundServices.add(service);
      if (Boolean(service) === Boolean(hostExceptions[address])) {
        const detail = service
          ? "remove the exception now that it is catalogued"
          : "no catalogue entry or exception";
        problems.push(`${address}: ${detail}`);
      }
    }
  }
  return { foundHosts, foundServices, problems };
}

function serviceProblems({ coverage, documentExists }, services) {
  const problems = [];
  const { runbooks, serviceExceptions } = coverage;
  for (const { id, operationalOwner } of services) {
    if (!operationalOwner?.trim() || operationalOwner === "unconfirmed")
      problems.push(`${id}: no operational owner`);
    const runbook = runbooks[id];
    if (runbook && !(DOC_PATH.test(runbook) && documentExists(runbook)))
      problems.push(`${id}: runbook ${runbook} does not exist`);
    if (runbook && serviceExceptions[id])
      problems.push(`${id}: remove the exception now that it has a runbook`);
    if (!(runbook || serviceExceptions[id]))
      problems.push(`${id}: no runbook or exception`);
  }
  return problems;
}

function inventoryProblems({ catalogue, folders }) {
  const ids = new Set(catalogue.services.map(({ id }) => id));
  const silent = catalogue.services.filter(({ environments }) => {
    const { sentry } = environments.production;
    return sentry.status === "unconfigured" && !sentry.reason?.trim();
  });
  return [
    ...folders
      .filter((id) => !ids.has(id))
      .map((id) => `${id}: app folder without a catalogue service`),
    ...silent.map(({ id }) => `${id}: no error reporting and no reason`),
  ];
}

function exceptionProblems(exceptions, subjects, today) {
  const problems = [];
  for (const [subject, entry] of Object.entries(exceptions)) {
    if (!subjects.has(subject))
      problems.push(`${subject}: exception no longer applies to a listed host`);
    const problem = exceptionProblem(entry, today);
    if (problem) problems.push(`${subject}: ${problem}`);
  }
  return problems;
}

export function coverageProblems(inputs, today) {
  const { foundHosts, foundServices, problems } = hostCoverage(inputs);
  const serviceIds = new Set([...foundServices].map(({ id }) => id));
  return [
    ...problems,
    ...inventoryProblems(inputs),
    ...serviceProblems(inputs, foundServices),
    ...exceptionProblems(inputs.coverage.hostExceptions, foundHosts, today),
    ...exceptionProblems(inputs.coverage.serviceExceptions, serviceIds, today),
  ];
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const problems = coverageProblems(
    readInputs(),
    new Date().toISOString().slice(0, 10)
  );
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
  else console.log("Every listed Cloudflare hostname is covered.");
}
