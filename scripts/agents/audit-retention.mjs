import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, sep } from "node:path";

const RUN_NAME = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-[a-f0-9-]{36}$/u;
const OUTPUT =
  /^(?:owned-run\.json|observations\.json|source-risks\.json|checkout-retained\.txt|[a-zA-Z0-9_.-]+\.log(?:\.\d+)?|(?:sentry|eregister-sends|wis2-sends|worker-jobs|notification-sweeps|secrets|backups)\.json)$/u;
/** Proves that a run is ours: without it, retention never touches the folder. */
const MARKER = "owned-run.json";
/** What the daily check installs inside its own run folder. */
const INSTALLED = [".venv", "home"];

/**
 * Remove the packages one run installed for itself (about 1.4 GB), and keep its
 * evidence. A folder that cannot be removed is noted, and retention takes it
 * later: it never fails the audit.
 */
export function removeInstalled(logs) {
  const failed = [];
  for (const name of INSTALLED)
    try {
      rmSync(join(logs, name), { recursive: true, force: true });
    } catch (error) {
      failed.push(`${name}: ${error.code ?? "unknown error"}`);
    }
  if (!failed.length) return;
  try {
    // Exclusive: sandboxed code could have planted a link under this name.
    writeFileSync(join(logs, "cleanup.log"), `${failed.join("\n")}\n`, {
      mode: 0o600,
      flag: "wx",
    });
  } catch {
    // The note is only a courtesy: a full disk must not fail the audit.
  }
}

const isRealFolder = (path) => {
  const stat = lstatSync(path);
  return stat.isDirectory() && !stat.isSymbolicLink();
};

/**
 * Remove one expired run: the installed folders first, because only they are
 * likely to get stuck, then the evidence, and the marker last. A removal that
 * stops halfway keeps the marker, so the next audit finishes it. A stuck run
 * must not stop this audit or later ones.
 */
function removeRun(path) {
  try {
    for (const name of INSTALLED)
      rmSync(join(path, name), { recursive: true, force: true });
    for (const name of readdirSync(path))
      if (name !== MARKER) rmSync(join(path, name));
    rmSync(join(path, MARKER));
    rmdirSync(path);
    return true;
  } catch (error) {
    console.error(
      `could not remove audit run ${basename(path)}: ${error.code ?? "unknown error"}`
    );
    return false;
  }
}

/** Evidence this audit wrote, or packages it installed: nothing unfamiliar. */
function isOwnOutput(path, file) {
  const full = join(path, file);
  if (INSTALLED.includes(file)) return isRealFolder(full);
  return OUTPUT.test(file) && lstatSync(full).isFile();
}

export function pruneEvidence(directory, now = Date.now()) {
  const root = realpathSync(directory);
  const runs = [];
  for (const name of readdirSync(root)) {
    if (!RUN_NAME.test(name)) continue;
    const path = join(root, name);
    if (!isRealFolder(path)) continue;
    try {
      const marker = JSON.parse(readFileSync(join(path, MARKER), "utf8"));
      if (
        marker.owner !== "grenmet-advisory-audit" ||
        marker.version !== 1 ||
        !Number.isFinite(Date.parse(marker.createdAt))
      )
        continue;
      const files = readdirSync(path);
      if (!files.every((file) => isOwnOutput(path, file))) continue;
      runs.push({ path, time: Date.parse(marker.createdAt) });
    } catch {
      /* Preserve unrecognized or incomplete directories. */
    }
  }
  runs.sort((left, right) => right.time - left.time);
  const removed = [];
  for (const [index, run] of runs.entries()) {
    if (index < 100 && now - run.time <= 14 * 86_400_000) continue;
    if (!realpathSync(run.path).startsWith(root + sep))
      throw new Error("Evidence path escaped its private directory");
    if (removeRun(run.path)) removed.push(run.path);
  }
  return removed.length;
}
