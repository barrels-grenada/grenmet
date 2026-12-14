import { createHash } from "node:crypto";
import { GRENMET_REPO } from "../lib/repo.mjs";

const NORMALIZE_PACKAGE = /[-_.]+/gu;
const VERSION_CLAUSE = /^(>=|<=|>|<|==|=|!=)\s*(\d+(?:\.\d+)*)$/u;
const UV_NAME = /^name = "([^"]+)"$/mu;
const UV_VERSION = /^version = "([^"]+)"$/mu;
const REQUIREMENTS_FILE = /requirements[^/]*\.txt$/u;
const REQUIREMENT_PIN = /^\s*([\w.-]+)(?:\[[^\]]+\])?==([^\s;\\]+)/u;
const PNPM_KEY = /^ {2}'?(.+)@([^:'()]+)(?:\([^']*\))?'?:\s*$/u;
const TRIVY_PACKAGE = /^Package: ([\w.+-]+)$/mu;
const TRIVY_SEVERITY = /^Severity: (CRITICAL|HIGH|MEDIUM|LOW|UNKNOWN)$/mu;
const TRIVY_FIXED = /^Fixed Version:([^\r\n]*)/mu;
const CVE_ID = /^CVE-\d{4}-\d+$/u;
const FIXED_VERSION = /^[\w.+:~,-]+$/u;

const normalize = (name) => name.toLowerCase().replace(NORMALIZE_PACKAGE, "-");
const numericVersion = /^\d+(?:\.\d+)*$/u;
const packageName = /^[a-zA-Z0-9@/_.+-]+$/u;
const manifestPath = /^[a-zA-Z0-9/_.-]+$/u;
const rank = { low: 0, moderate: 1, medium: 1, high: 2, critical: 3 };
export const groupKey = (name, manifest) =>
  `security:dependabot:group:${createHash("sha256")
    .update(JSON.stringify([normalize(name), manifest]))
    .digest("hex")
    .slice(0, 24)}`;

// Fail open for reporting: unfamiliar syntax, ranges and prereleases are never
// evidence of a fix. Every resolved version must be at least the patched release.
export function atLeast(version, fixed) {
  if (!(numericVersion.test(version) && numericVersion.test(fixed)))
    return false;
  const a = version.split(".").map(Number);
  const b = fixed.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}
// GitHub pip ranges are comma-separated intersections. Unknown constraints do
// not prove safety. Check this as well as the first patched release because a
// later release line may be vulnerable again.
export function outsideVulnerableRange(version, range) {
  if (!range) return true;
  const clauses = range
    .split(",")
    .map((part) => part.trim().match(VERSION_CLAUSE));
  if (clauses.some((clause) => !clause)) return false;
  const affected = clauses.every(([, operator, boundary]) => {
    const ge = atLeast(version, boundary);
    const le = atLeast(boundary, version);
    if (operator === ">=") return ge;
    if (operator === "<=") return le;
    if (operator === ">") return ge && !le;
    if (operator === "<") return le && !ge;
    if (operator === "!=") return !(ge && le);
    return ge && le;
  });
  return !affected;
}
function uvVersions(text, name) {
  const versions = [];
  for (const block of text.split("[[package]]").slice(1)) {
    const pkg = block.match(UV_NAME)?.[1];
    const version = block.match(UV_VERSION)?.[1];
    if (pkg && normalize(pkg) === normalize(name) && version)
      versions.push(version);
  }
  return versions;
}

function requirementVersions(text, name) {
  const versions = [];
  for (const line of text.split("\n")) {
    const match = line.match(REQUIREMENT_PIN);
    if (match && normalize(match[1]) === normalize(name))
      versions.push(match[2]);
  }
  return versions;
}

// Package keys under packages/snapshots; includes every installed version.
function pnpmVersions(text, name) {
  const versions = [];
  for (const line of text.split("\n")) {
    const match = line.match(PNPM_KEY);
    if (match && match[1] === name) versions.push(match[2]);
  }
  return versions;
}

function packageJsonVersions(text, name) {
  const pkg = JSON.parse(text);
  const fields = ["dependencies", "devDependencies", "optionalDependencies"];
  return fields.filter((field) => pkg[field]?.[name]).map((f) => pkg[f][name]);
}

export function resolvedVersions(text, manifest, name) {
  let versions = [];
  if (manifest.endsWith("uv.lock")) versions = uvVersions(text, name);
  else if (REQUIREMENTS_FILE.test(manifest))
    versions = requirementVersions(text, name);
  else if (manifest.endsWith("pnpm-lock.yaml"))
    versions = pnpmVersions(text, name);
  else if (manifest.endsWith("package.json"))
    versions = packageJsonVersions(text, name);
  return [...new Set(versions)];
}

function groupAlerts(alerts) {
  const groups = new Map();
  for (const alert of alerts) {
    if (!Number.isSafeInteger(alert.number)) continue;
    const name = alert.dependency?.package?.name;
    const manifest = alert.dependency?.manifest_path;
    if (
      !(
        name &&
        manifest &&
        packageName.test(name) &&
        manifestPath.test(manifest)
      ) ||
      manifest.split("/").includes("..")
    )
      throw new Error("Unrecognized dependency identity");
    const key = groupKey(name, manifest);
    if (!groups.has(key)) groups.set(key, { key, name, manifest, alerts: [] });
    groups.get(key).alerts.push(alert);
  }
  return groups;
}

function isFixedBy(alert, versions) {
  const patched =
    alert.security_vulnerability?.first_patched_version?.identifier;
  return (
    patched &&
    versions.length &&
    versions.every(
      (v) =>
        atLeast(v, patched) &&
        outsideVulnerableRange(
          v,
          alert.security_vulnerability?.vulnerable_version_range
        )
    )
  );
}

function trackingIssueFor({ manifest, name, hasOpen, hasOutstanding }) {
  if (manifest === "surface/api/requirements.txt") return 722;
  if (
    (manifest === "uv.lock" &&
      ["brotlicffi", "filelock", "twisted", "gdal"].includes(
        normalize(name)
      )) ||
    (manifest === "geonetcast/pyproject.toml" && normalize(name) === "gdal")
  )
    return 733;
  if (hasOpen && !hasOutstanding) return 721;
}

const sortedNumbers = (list) => list.map((a) => a.number).sort((a, b) => a - b);

function worstSeverity(outstanding) {
  return outstanding.reduce(
    (best, a) =>
      (rank[a.security_advisory?.severity] ?? 1) > rank[best]
        ? a.security_advisory.severity
        : best,
    "low"
  );
}

function dependencyObservation(group, versions) {
  const { key, name, manifest } = group;
  const open = group.alerts.filter((a) => a.state === "open");
  const fixed = open.filter((a) => isFixedBy(a, versions));
  const outstanding = open.filter((a) => !fixed.includes(a));
  const numbers = sortedNumbers(open);
  return {
    key,
    title: `Dependency advisories: ${name} in ${manifest}`,
    status: outstanding.length ? "fail" : "pass",
    severity: rank[worstSeverity(outstanding)] >= 2 ? "high" : "normal",
    owner: "Claude",
    command: `gh api repos/${GRENMET_REPO}/dependabot/alerts --paginate; git show origin/dev:${manifest}`,
    summary: `${name} in ${manifest}. Open alert numbers: ${numbers.join(", ") || "none"}. Needs action: ${
      sortedNumbers(outstanding).join(", ") || "none"
    }. Fixed on origin/dev: ${
      sortedNumbers(fixed).join(", ") || "none"
    }; resolved versions: ${versions.join(", ") || "not confirmed"}. Dependabot scans main; fixes on dev await release.`,
    alertNumbers: group.alerts.map((a) => a.number),
    openAlertNumbers: numbers,
    trackingIssue: trackingIssueFor({
      manifest,
      name,
      hasOpen: open.length > 0,
      hasOutstanding: outstanding.length > 0,
    }),
  };
}

export async function dependencyObservations(alerts, readDevFile = () => "") {
  const groups = groupAlerts(alerts);
  const files = new Map();
  const result = [];
  for (const group of groups.values()) {
    const { name, manifest } = group;
    if (!files.has(manifest)) files.set(manifest, await readDevFile(manifest));
    const versions = resolvedVersions(files.get(manifest), manifest, name);
    result.push(dependencyObservation(group, versions));
  }
  return result;
}

export function trivyObservation(alerts) {
  const open = alerts.filter((a) => a.state === "open");
  const groups = new Map();
  const cves = new Set();
  const otherFindings = new Set();
  for (const alert of open) {
    const message = alert.most_recent_instance?.message?.text ?? "";
    const name = message.match(TRIVY_PACKAGE)?.[1] ?? "unknown";
    const severity = message.match(TRIVY_SEVERITY)?.[1] ?? "UNKNOWN";
    const fixed = message.match(TRIVY_FIXED)?.[1]?.trim();
    const cve = CVE_ID.test(alert.rule?.id)
      ? alert.rule.id
      : `alert ${alert.number}`;
    if (CVE_ID.test(alert.rule?.id)) cves.add(cve);
    else otherFindings.add(alert.rule?.id ?? cve);
    const key = `${severity} / ${name}`;
    if (!groups.has(key)) groups.set(key, []);
    groups
      .get(key)
      .push(
        `${cve} (${fixed && FIXED_VERSION.test(fixed) ? `fixed: ${fixed}` : "no fixed version reported"})`
      );
  }
  return {
    key: "security:code-scanning:trivy-main-docker",
    alertNumbers: alerts.map((a) => a.number),
    alertSource: "code-scanning",
    title: "Trivy main Docker image vulnerabilities (Debian 12)",
    status: open.length ? "fail" : "pass",
    severity: "high",
    owner: "Claude",
    command: `gh api repos/${GRENMET_REPO}/code-scanning/alerts --paginate`,
    summary: `${open.length} open Trivy alerts, ${cves.size} distinct CVEs, ${otherFindings.size} non-CVE findings in main's ci-api.yml docker scan (Debian 12 base). This is main scan evidence, not proof of dev exposure; rescan dev before remediation. `,
    details: [...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([key, entries]) =>
          `${key}: ${[...new Set(entries)].sort().join(", ")}.`
      ),
  };
}
