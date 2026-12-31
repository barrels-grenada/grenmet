// Was this open PR thrown out of the merge queue? GitHub shows an ejected PR as
// plain OPEN and CLEAN, so nobody sees that the merge group failed (#4361).
// Reads GET endpoints only, through a `gh(args) => {status, stdout, stderr}`.
//
// "Ejected" = the newest queue event on the PR timeline is
// `removed_from_merge_queue` and no commit was pushed after it (a new commit
// means the author acted on it). The failed merge-group run is the newest
// failed `merge_group` run on a `gh-readonly-queue/dev/pr-<n>-*` branch.
//
// `retry` is true when the queue itself removed the PR, it was the first time
// for this head, and every job that broke the group was cut off by its time
// limit (GitHub says so on the job; a cancelled one without that note was
// stopped by somebody or by another job) or stopped in a step that only talks to another service. Then nothing
// was found in the change, and the same reviewed head may enter the queue once
// more: the queue runs every required check again.

const TEXT_LIMIT = 120;
const JOBS_SHOWN = 6;
const QUEUE_LOGIN = "github-merge-queue[bot]";
const PAGE = 100;
// Steps that fetch or send files and run none of the change's own code. A step
// that can fail because of the change (tests, builds, `Install dependencies`)
// does not belong here.
const SERVICE_STEPS = new Set([
  "Checkout code",
  "Download coverage data",
  "Download shard ledgers",
  "Fetch the pinned IWXXM schemas",
  "Install uv",
  "Log in to Docker Hub for base images",
  "Log in to GitHub Container Registry (build cache is read-only here)",
  "Set up Docker Buildx",
  "Set up job",
  "Set up Python",
  "Upload Trivy results to GitHub Security tab",
  "Upload Trivy scan results to GitHub Security tab",
]);
// Jobs that only report that another job failed.
const GATE_STEPS = new Set([
  "Check all jobs",
  "Require every shard, the fuzz suite and the coverage floor",
  "Verify checks and selected images",
]);
const GOOD = new Set(["success", "skipped", "neutral"]);
const TIME_LIMIT = /exceeded the maximum execution time/u;

function clean(text, limit = TEXT_LIMIT) {
  // Control characters (and C1) become spaces so GitHub text cannot redraw a terminal.
  const safe = [...String(text ?? "")]
    .map((ch) => {
      const code = ch.codePointAt(0);
      return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : ch;
    })
    .join("")
    .trim();
  return safe.length > limit ? `${safe.slice(0, limit - 1)}…` : safe;
}

function timeOf(text) {
  const time = Date.parse(text ?? "");
  return Number.isNaN(time) ? null : time;
}

function readJson(gh, args) {
  const result = gh(args);
  if (result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

/** When this timeline event put a new head on the PR, else null. */
function pushTime(event) {
  if (event?.event === "committed")
    return event.committer?.date ?? event.author?.date;
  if (event?.event === "head_ref_force_pushed") return event.created_at;
  return null;
}

/** The removal event when it is the newest queue event and still unanswered, else null. */
export function latestEjection(events, now = Date.now()) {
  const queue = events
    .filter(
      (e) =>
        e?.event === "added_to_merge_queue" ||
        e?.event === "removed_from_merge_queue"
    )
    .map((e) => ({ e, at: timeOf(e.created_at) }))
    .filter((x) => x.at !== null)
    .sort((a, b) => a.at - b.at);
  const last = queue.at(-1);
  if (last?.e.event !== "removed_from_merge_queue") return null;
  // A commit or force-push after the removal is the author's answer to it.
  const answered = events.some((e) => {
    const at = timeOf(pushTime(e));
    // The date of a commit is its author's to choose: one from the future says
    // nothing about when it was pushed.
    return at !== null && at > last.at && at <= now;
  });
  if (answered) return null;
  const pushed = Math.max(
    0,
    ...events.map((e) => timeOf(pushTime(e)) ?? 0).filter((at) => at <= last.at)
  );
  const added = queue.findLast((x) => x.e.event === "added_to_merge_queue");
  return {
    addedMs: added?.at ?? null,
    at: last.e.created_at,
    atMs: last.at,
    byQueue: last.e.actor?.login === QUEUE_LOGIN,
    removals: queue.filter(
      (x) => x.e.event === "removed_from_merge_queue" && x.at > pushed
    ).length,
  };
}

/**
 * "gate" | "service" | "stopped" | "change": what a job that did not pass
 * points to. `overTime` says whether GitHub noted that its time limit ended it.
 */
export function jobCause(job, overTime = () => false) {
  const cut = job.conclusion === "cancelled" || job.conclusion === "timed_out";
  if (cut) {
    // A step that had already failed counts, whatever stopped the job later.
    const failed = (job.steps ?? []).filter(
      (step) => step.conclusion === "failure"
    );
    if (failed.some((step) => !SERVICE_STEPS.has(step.name))) return "change";
    return job.conclusion === "timed_out" || overTime(job)
      ? "service"
      : "stopped";
  }
  const broken = (job.steps ?? []).filter((step) => !GOOD.has(step.conclusion));
  if (broken.length === 0) return "change";
  if (broken.every((step) => GATE_STEPS.has(step.name))) return "gate";
  return broken.every((step) => SERVICE_STEPS.has(step.name))
    ? "service"
    : "change";
}

/** The runs of the newest queue group that tested this PR, or [] when unsure. */
function lastGroup(runs, number, { addedMs, atMs }) {
  const mine = runs
    .filter(
      (run) =>
        run?.event === "merge_group" &&
        String(run.head_branch).startsWith(
          `gh-readonly-queue/dev/pr-${number}-`
        ) &&
        timeOf(run.created_at) >= addedMs &&
        timeOf(run.created_at) <= atMs
    )
    .sort((a, b) => timeOf(b.created_at) - timeOf(a.created_at));
  return mine.filter((run) => run.head_sha === mine[0].head_sha);
}

/** True when only other services or time limits broke the group (see the top). */
function brokenByServices(gh, repo, number, ejected) {
  if (!(ejected.byQueue && ejected.removals === 1 && ejected.addedMs))
    return false;
  const iso = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
  const listed = readJson(gh, [
    "api",
    `repos/${repo}/actions/runs?event=merge_group&created=${iso(ejected.addedMs)}..${iso(ejected.atMs)}&per_page=${PAGE}`,
  ]);
  const runs = listed?.workflow_runs;
  if (!Array.isArray(runs) || (listed.total_count ?? 0) > runs.length)
    return false;
  const group = lastGroup(runs, number, ejected);
  // A run that still goes on, or was not listed, could hold a real failure.
  if (group.length === 0 || group.some((run) => run.status !== "completed"))
    return false;
  const overTime = (job) =>
    (
      readJson(gh, ["api", `repos/${repo}/check-runs/${job.id}/annotations`]) ??
      []
    ).some((note) => TIME_LIMIT.test(note.message ?? ""));
  const causes = [];
  for (const run of group.filter((entry) => !GOOD.has(entry.conclusion))) {
    const list = readJson(gh, [
      "api",
      `repos/${repo}/actions/runs/${run.id}/jobs?per_page=${PAGE}`,
    ]);
    if (!list?.jobs || (list.total_count ?? 0) > list.jobs.length) return false;
    causes.push(
      ...list.jobs
        .filter((job) => !GOOD.has(job.conclusion))
        .map((job) => jobCause(job, overTime))
    );
  }
  return causes.includes("service") && !causes.includes("change");
}

/** The newest failed merge-group run for this PR, with its failed job names. */
export function failedGroupRun(runs, number) {
  const mine = (runs ?? [])
    .filter(
      (r) =>
        r?.event === "merge_group" &&
        r.conclusion === "failure" &&
        typeof r.head_branch === "string" &&
        r.head_branch.startsWith(`gh-readonly-queue/dev/pr-${number}-`)
    )
    .sort((a, b) => (timeOf(b.created_at) ?? 0) - (timeOf(a.created_at) ?? 0));
  return mine[0] ?? null;
}

/**
 * null when the PR is not ejected; {unread: true} when its timeline could not
 * be read, so that a merge can wait; else
 * {at, run: {id, url, name} | null, jobs: [names], retry: boolean}.
 */
export function readEjection(gh, repo, number) {
  const timeline = readJson(gh, [
    "api",
    `repos/${repo}/issues/${number}/timeline?per_page=100`,
    "--paginate",
    "--slurp",
  ]);
  if (!Array.isArray(timeline)) return { unread: true };
  const ejected = latestEjection(timeline.flat());
  if (!ejected) return null;
  const listed = readJson(gh, [
    "api",
    `repos/${repo}/actions/runs?event=merge_group&status=failure&per_page=100`,
  ]);
  const run = failedGroupRun(listed?.workflow_runs, number);
  const retry = brokenByServices(gh, repo, number, ejected);
  if (!run) return { at: ejected.at, run: null, jobs: [], retry };
  const jobList = readJson(gh, [
    "api",
    `repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`,
  ]);
  const jobs = (jobList?.jobs ?? [])
    .filter((j) => j.conclusion === "failure" || j.conclusion === "timed_out")
    .map((j) => clean(j.name, 60));
  return {
    at: ejected.at,
    run: {
      id: run.id,
      name: clean(run.name, 60),
      url: clean(run.html_url, 200),
    },
    jobs,
    retry,
  };
}

/** One line: what to read. */
export function describeEjection(ejection) {
  const run = ejection.run
    ? `failed merge-group run ${ejection.run.url || ejection.run.id}${
        ejection.jobs.length > 0
          ? `, failed jobs: ${ejection.jobs.slice(0, JOBS_SHOWN).join(", ")}${ejection.jobs.length > JOBS_SHOWN ? ` and ${ejection.jobs.length - JOBS_SHOWN} more` : ""}`
          : ""
      }`
    : "no failed merge-group run found (removed by hand, or the run is not listed)";
  return `removed from the merge queue at ${clean(ejection.at)}; ${run}`;
}
