---
name: preview
description: "Starts one web app on this machine for a live preview and reports the address to open: checks the environment, starts the local services the app needs, runs the app's dev server and confirms it answers. Use when the user wants to see a change live, says preview, show me, run it locally or open the app, or before a hands-on session on a web app."
allowed-tools: Bash(.claude/skills/stack-doctor/scripts/check.sh), Bash(pnpm dev:web:*), Bash(pnpm dev:pwa:*), Bash(curl -sI http://localhost:*), Bash(curl -fsS http://localhost:8000/api/v1/utils/health-check/)
---

# Preview

Show one app running locally so the user can watch changes as they are made.
Host only: `pnpm start` and `pnpm dev:web:*` never run inside the devcontainer
(root `AGENTS.md`).

## Steps

1. Check the environment. Run exactly:

   ```bash
   .claude/skills/stack-doctor/scripts/check.sh
   ```

   Done when it reports the host (not the devcontainer) and one Docker engine.
   On any `FAIL`, stop and follow the `stack-doctor` skill; do not start
   anything on a broken environment.

2. Pick the app and its port from `docs/ports.md` (the single source of truth).
   If the user did not name an app, use the one whose files the current task
   changes; ask only when that is still unclear. Done when you have the script
   name (`dev:web:<app>` or `dev:pwa:<app>`) and the port.

3. If the port already answers (`curl -sI http://localhost:<port>`), a dev
   server is running: skip to step 6 and report it. Never start a second one
   or stop a server you did not start.

4. Make sure the local services are up when the app calls the API (most do;
   the static sites do not). Run exactly:

   ```bash
   curl -fsS http://localhost:8000/api/v1/utils/health-check/
   ```

   If it answers, the services are already running, possibly for another
   session: use them as they are and go to step 5. Never run `pnpm start` then.

   If it does not answer, the services need starting. `pnpm start` rebuilds the
   shared API and worker containers from the checkout it runs in and migrates
   the shared database, so it runs only from the main checkout on `dev`
   (`git -C <main checkout> branch --show-current` prints `dev`), never from a
   task worktree. In a task worktree, stop and ask the user to run `pnpm start`
   in the main checkout, or to say that you may. If `pnpm start` fails because
   an `.env.local` file is missing, stop and report it: never create or edit
   env files. Done when the health check answers; if it does not within two
   minutes of starting, stop and report the output of `docker ps`.

5. Start the dev server in the background: `pnpm dev:web:<app>`. Done when
   `curl -sI http://localhost:<port>` returns a status line. Read the server
   output for compile errors before reporting success.

6. Report in three lines: the address (`http://localhost:<port>`), what is
   running (services, dev server), and how to stop it. The dev server reloads
   on save, so later edits need no restart.

## Rules

- One app at a time unless the user asks for more: each dev server is a heavy
  job on a shared machine.
- Leave the services running when done; stop the dev server only if the user
  asks. Never run `pnpm stop` on your own: other sessions may be using the
  services.
- The dev server shows this checkout's web code against whatever API the
  running services were built from. If the task also changes the API, say so
  in the report: the preview will not show those API changes.
- A preview is not a test. Run the tests of the code you changed as well.
