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
/**
 * What the collector (`write_private_json` in audit-operations.py) leaves when
 * the machine stops while it writes a receipt: the receipt's name with a dot in
 * front and eight random characters behind it.
 */
const UNFINISHED =
  /^\.(?:sentry|eregister-sends|wis2-sends|worker-jobs|notification-sweeps|secrets|backups)\.json\.[a-z0-9_]{8}$/u;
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
 * Remove the run's own folder once its marker is gone. A file that arrived in
 * between makes this fail; the marker then goes back, because a folder without
 * it would never be judged again.
 */
function removeEmptied(path, marker) {
  try {
    rmdirSync(path);
  } catch (error) {
    // Exclusive: never write over, or through a link at, whatever arrived.
    writeFileSync(join(path, MARKER), marker, { mode: 0o600, flag: "wx" });
    throw error;
  }
}

/**
 * Remove one expired run: the installed folders first, because only they are
 * likely to get stuck, then the evidence, and the marker last. Only the checked
 * `files` go: when anything else appeared meanwhile, or the removal stops
 * halfway, the marker stays and the next audit judges the run again. A stuck run
 * must not stop this audit or later ones.
 */
function removeRun({ path, files, marker }, remove) {
  try {
    for (const name of INSTALLED)
      if (files.includes(name)) remove(join(path, name), { recursive: true });
    for (const name of files)
      if (name !== MARKER && !INSTALLED.includes(name))
        remove(join(path, name));
    if (readdirSync(path).some((name) => name !== MARKER))
      throw new Error("holds a file that was not checked");
    remove(join(path, MARKER));
    removeEmptied(path, marker);
    return true;
  } catch (error) {
    console.error(
      `could not remove audit run ${basename(path)}: ${error.code ?? error.message}`
    );
    return false;
  }
}

/** Evidence this audit wrote, or packages it installed: nothing unfamiliar. */
function isOwnOutput(path, file) {
  const full = join(path, file);
  if (INSTALLED.includes(file)) return isRealFolder(full);
  return (
    (OUTPUT.test(file) || UNFINISHED.test(file)) && lstatSync(full).isFile()
  );
}

/** False when another audit has just removed the run. Outside `root` it throws. */
function isStillThere(path, root) {
  let real;
  try {
    real = realpathSync(path);
  } catch {
    return false;
  }
  if (!real.startsWith(root + sep))
    throw new Error("Evidence path escaped its private directory");
  return true;
}

export function pruneEvidence(directory, now = Date.now(), remove = rmSync) {
  const root = realpathSync(directory);
  const runs = [];
  for (const name of readdirSync(root)) {
    if (!RUN_NAME.test(name)) continue;
    const path = join(root, name);
    try {
      if (!isRealFolder(path)) continue;
      const text = readFileSync(join(path, MARKER), "utf8");
      const marker = JSON.parse(text);
      if (
        marker.owner !== "grenmet-advisory-audit" ||
        marker.version !== 1 ||
        !Number.isFinite(Date.parse(marker.createdAt))
      )
        continue;
      const files = readdirSync(path);
      if (!files.every((file) => isOwnOutput(path, file))) continue;
      runs.push({
        path,
        files,
        marker: text,
        time: Date.parse(marker.createdAt),
      });
    } catch {
      /* Preserve unrecognized or incomplete directories, and skip one that
         another audit has just removed. */
    }
  }
  runs.sort((left, right) => right.time - left.time);
  const removed = [];
  for (const [index, run] of runs.entries()) {
    if (index < 100 && now - run.time <= 14 * 86_400_000) continue;
    if (!isStillThere(run.path, root)) continue;
    if (removeRun(run, remove)) removed.push(run.path);
  }
  return removed.length;
}
