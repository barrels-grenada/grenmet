# Walk a screen in a cloud container

For a Claude cloud thread, which has no Docker. The limits and the report of
[SKILL.md](SKILL.md) hold here too: made-up data and local addresses only. Ask
before anything deploys, sends, or deletes something you did not make.

## Start, walk, stop

From the repository root. The first start installs and builds (a few minutes).

```bash
bash .claude/skills/verify/cloud-stack.sh up hr
bash .claude/skills/verify/cloud-stack.sh role admin@example.com hr-admin
node .claude/skills/verify/cloud-shots.mjs http://localhost:3016/gaa --as admin@example.com --password changethis --cookie hr_session
bash .claude/skills/verify/cloud-stack.sh down
```

`up` takes a folder name under `apps/web`. It starts Postgres, Redis, the
journey API on 8000 and that app's dev server. Logs are in `/tmp/verify-cloud/`.
It refuses a port somebody else holds.

`cloud-shots.mjs` saves 390 and 1280 px, light and dark, to `/tmp/verify-shots/`.
Leave out `--as` for a public page. Use `/opt/node22/bin/node` or
`/opt/node24/bin/node`.

Cookie by app: `hr_session` (HR), `ops_session` (Ops), `admin_session` (GMS
Admin). For another app, search its `src` for `SESSION_COOKIE_NAME`.

## Press a button

`--fill` and `--press` act once, before the first picture. The page is then
loaded again, so the pictures show what was kept. `--see` must be on each.

```bash
bash .claude/skills/verify/cloud-stack.sh up ops
node .claude/skills/verify/cloud-shots.mjs http://localhost:3044/gaa --as admin@example.com --password changethis --cookie ops_session --fill "What happened=Walk test entry" --press "Add entry"
node .claude/skills/verify/cloud-shots.mjs http://localhost:3044/gaa/log --as admin@example.com --password changethis --cookie ops_session --see "Walk test entry"
```

Labels and button names are exact. The second command proves the save where the
first page does not list what it saved. A press that needs a second step or an
authenticator code still needs a script of its own.

## Accounts

| Account | Password | For |
| --- | --- | --- |
| `admin@example.com` | `changethis` | Barrels administrator, no staff access |
| `e2e.requester@example.com` | `e2e-hr-pass-123` | ordinary staff, with a record |
| `e2e.approver@example.com` | `e2e-hr-pass-123` | HR supervisor |

Others are in `apps/api/fastapi/scripts/seed_e2e_*.py`. When a page needs a role
that no account has, give it in the walk database with `cloud-stack.sh role`, as
above. A Barrels administrator needs `hr-admin` before HR opens at all.

## Mistakes to avoid

- **"no faults" is not a pass.** "No HR access yet" and "only an administrator
  can change roles" are healthy pages. Read the quoted heading, then open the
  pictures.
- In a full-page picture, a fixed bar such as the phone's bottom navigation sits
  part way down. That is the camera, not the page.
- One press is not step 5 of SKILL.md. Failing requests, going back and a second
  person still need a script for the screen in hand.
- The API runs without its worker, so nothing queued is sent or processed.

## It worked when

`up` ends with `cloud-stack: up`, each of the four lines names the screen you
changed and says `no faults`, the pictures show its real content, and `down`
leaves ports 8000 and the app's free.
