// Files a push or pull request changed, shared by the check selectors.

import { execFileSync } from "node:child_process";

const zeroSha = /^0+$/u;

export function changedPaths(
  event,
  git = (args) =>
    execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
) {
  // A merge group (merge queue) carries its own base and head: the queued PRs
  // on top of dev. It is read like a dev push of those commits.
  let base = event.merge_group?.base_sha ?? event.before;
  const head =
    event.merge_group?.head_sha ?? event.pull_request?.head?.sha ?? event.after;
  if (event.pull_request)
    base = git(["merge-base", event.pull_request.base.sha, head]).trim();
  if (!(base && head) || zeroSha.test(base))
    throw new Error("No trustworthy comparison base");
  return git(["diff", "--no-renames", "--name-only", "-z", base, head])
    .split("\0")
    .filter(Boolean);
}
