# Corrective work by release

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22

A corrective pull request undoes, repairs or completes work that an earlier
change broke. Count reverts, hotfixes and fixes to work just merged. Count each
pull request once, under the first release tag that contains its merge, even
if it adds a feature, fixes several problems or takes several commits.

Divide the corrective count by all task pull requests shipped in that release,
including the corrective ones. Record environment rollbacks with no merge
separately. They never enter the rate. Use the incident record for rollbacks.
Merge history alone cannot confirm zero.

## Release record

The rate fell from 4.8% to 2.0% for these three examples. The two rows give
minimum rates because other repairs may be missing.

| Release | Task pull requests | Corrective | Rate | Rollbacks | Cause |
| --- | --- | --- | --- | --- | --- |
| v1.18.0 | 42 | 2 (#2378, #2396) | 4.8% | Unknown | #2378 added startup checks and supplied the secrets the restore drill and Postgres upgrade workflow now needed.<br>#2396 fixed the test from #2377 that failed on `dev` when the secret type changed. |
| v1.19.0 | 50 | 1 (#2391) | 2.0% | Unknown | #2391 added a bot check for Events ticket claims and fixed the deployment settings so the check used its own switch. |

Keep both weekly reports alongside this release record because
`scripts/agents/flow.mjs` counts commit subjects starting with `Revert` and
`scripts/agents/factory-week.mjs` counts the pull requests those reverts undid.

## Check the numbers

Use consecutive release tags in `git log --merges vA..vB`. A merge date can
put a change in the wrong release. List each task number and merge commit,
excluding branch merges and promotions from `dev` to `staging` and from
`staging` to `main`. Read the changes to decide which count as corrective.

```sh
for range in v1.17.0..v1.18.0 v1.18.0..v1.19.0
do
  echo "$range"
  git log --merges "$range" --format='%s %h' |
    awk '/^Merge pull request #[0-9]+ from / && $6 !~ /^[^/]+\/(dev|staging)$/ && !seen[$4]++ {print $4, $NF}
         END {print "Total", length(seen)}'
done
```

1. **Exclude promotions.** `git log --merges v1.17.0..v1.18.0 --format=%s | grep -Ec '^Merge pull request #'` gives 44. The list above omits promotions #2435 and #2437, leaving 42.
2. **Count once.** `git log --no-merges --format=%s d4f357043^1..d4f357043^2 | grep -E 'drill|upgrade'` shows two fixes under one merge. The list has one entry for #2378.
3. **Check the first tag.** Run this for the three merge commits in table order.
   Expect `v1.18.0`, `v1.18.0` and `v1.19.0`.

   ```sh
   for commit in d4f357043 930e06d79 6f658ec24
   do
     git tag --contains "$commit" --sort=version:refname 'v[0-9]*' | head -1
   done
   ```

## If the rate rises

Review the causes alongside failed checks and incidents at the
[Sunday retrospective](../scrum.md#events-ch-19-22-grenada-time).
File at most two actions as stories for the next sprint.
