// Several runs of one check can sit on the same head (a rerun, a label event
// that cancelled the run before it, a re-trigger). Only the newest says anything
// about the head, so every reader of check runs judges that one (#3522).
//
// Works on the shapes in use: `gh pr checks --json` (bucket, state, workflow,
// startedAt, link), the GraphQL rollup (workflowName, startedAt, databaseId,
// detailsUrl) and the REST check-runs API (started_at, id, details_url).
//
// Which run is newer:
// 1. both runs have a run id: the higher id (ids only grow);
// 2. else both have a believable start time: the later time;
// 3. else (a queued run has no start time, or a field was not asked for) the
//    WORSE outcome wins, so missing data can only make a head wait or fail,
//    never hide a failure or a run still going. A start time is believable
//    when it is after 2000 (GitHub's zero date is 0001-01-01) and not in the
//    future, which a check app could otherwise use to pin its run as newest.

const MIN_TIME = Date.UTC(2000, 0, 1);
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const JOB_ID = /\/job\/(\d+)/u;
const RUN_ID = /\/runs\/(\d+)/u;

const RANK = { fail: 3, pass: 0, pending: 2 };
const OK_STATES = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);
const WAITING_STATES = new Set([
  "EXPECTED",
  "IN_PROGRESS",
  "PENDING",
  "QUEUED",
  "REQUESTED",
  "WAITING",
]);

const upper = (value) => String(value ?? "").toUpperCase();

/** Start time in ms, or null when missing, zero or in the future. */
export function startOf(check, now = Date.now()) {
  const raw = check.startedAt ?? check.started_at ?? check.createdAt;
  const time = Date.parse(raw ?? "");
  if (Number.isNaN(time) || time < MIN_TIME || time > now + FUTURE_SKEW_MS) {
    return null;
  }
  return time;
}

/** Run id: databaseId, id, or the job (else run) id inside a link. */
export function idOf(check) {
  const direct = Number(check.databaseId ?? check.id);
  if (Number.isSafeInteger(direct) && direct > 0) {
    return direct;
  }
  const link = String(
    check.link ?? check.detailsUrl ?? check.details_url ?? ""
  );
  const found = link.match(JOB_ID) ?? link.match(RUN_ID);
  return found ? Number(found[1]) : null;
}

/** 0 passing, 2 pending, 3 failing (cancelled included), whatever the shape. */
export function badness(check) {
  if (check.bucket) {
    if (check.bucket === "pass" || check.bucket === "skipping") {
      return RANK.pass;
    }
    return check.bucket === "pending" ? RANK.pending : RANK.fail;
  }
  if (check.status !== undefined) {
    if (upper(check.status) !== "COMPLETED") {
      return RANK.pending;
    }
    return OK_STATES.has(upper(check.conclusion)) ? RANK.pass : RANK.fail;
  }
  const state = upper(check.state);
  if (OK_STATES.has(state)) {
    return RANK.pass;
  }
  return WAITING_STATES.has(state) ? RANK.pending : RANK.fail;
}

/** Workflow and name: a same-named check in another workflow is a different check. */
export const workflowKey = (check) =>
  `${check.workflow ?? check.workflowName ?? ""}\n${check.name ?? check.context ?? ""}`;

/** True when `candidate` should replace `current` as the newest run. */
function newer(candidate, current, now) {
  const a = idOf(candidate);
  const b = idOf(current);
  if (a !== null && b !== null && a !== b) {
    return a > b;
  }
  const at = startOf(candidate, now);
  const bt = startOf(current, now);
  if (at !== null && bt !== null && at !== bt) {
    return at > bt;
  }
  return badness(candidate) >= badness(current);
}

/**
 * The newest run of each check, in the order the checks first appear.
 * `keyOf` names a check; the default is workflow plus name.
 */
export function newestChecks(checks, keyOf = workflowKey, now = Date.now()) {
  const newest = new Map();
  for (const check of checks) {
    const key = keyOf(check);
    const current = newest.get(key);
    if (current === undefined || newer(check, current, now)) {
      newest.set(key, check);
    }
  }
  return [...newest.values()];
}
