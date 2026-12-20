// Was this open PR thrown out of the merge queue? GitHub shows an ejected PR as
// plain OPEN and CLEAN, so nobody sees that the merge group failed (#4361).
// Reads GET endpoints only, through a `gh(args) => {status, stdout, stderr}`.
//
// "Ejected" = the newest queue event on the PR timeline is
// `removed_from_merge_queue` and no commit was pushed after it (a new commit
// means the author acted on it). The failed merge-group run is the newest
// failed `merge_group` run on a `gh-readonly-queue/dev/pr-<n>-*` branch.

const TEXT_LIMIT = 120;
const JOBS_SHOWN = 6;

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
export function latestEjection(events) {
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
    return at !== null && at > last.at;
  });
  return answered ? null : { at: last.e.created_at, atMs: last.at };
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
 * null when the PR is not ejected (or GitHub could not be read: an unreadable
 * timeline never invents an ejection); else
 * {at, run: {id, url, name} | null, jobs: [names]}.
 */
export function readEjection(gh, repo, number) {
  const timeline = readJson(gh, [
    "api",
    `repos/${repo}/issues/${number}/timeline?per_page=100`,
    "--paginate",
    "--slurp",
  ]);
  if (!Array.isArray(timeline)) return null;
  const ejected = latestEjection(timeline.flat());
  if (!ejected) return null;
  const listed = readJson(gh, [
    "api",
    `repos/${repo}/actions/runs?event=merge_group&status=failure&per_page=100`,
  ]);
  const run = failedGroupRun(listed?.workflow_runs, number);
  if (!run) return { at: ejected.at, run: null, jobs: [] };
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
