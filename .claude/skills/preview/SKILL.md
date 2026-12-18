---
name: preview
description: "Starts one web app on this machine for a live preview and reports the address to open: checks the environment, starts the local services the app needs, runs the app's dev server and confirms it answers. Use when the user wants to see a change live, says preview, show me, run it locally or open the app, or before a hands-on session on a web app."
allowed-tools: Bash(.claude/skills/stack-doctor/scripts/check.sh), Bash(pnpm start), Bash(pnpm dev:web:*), Bash(pnpm dev:pwa:*), Bash(curl *)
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

4. Start the local services when the app calls the API (most do; the static
   sites do not). Run `pnpm start`, then wait for
   `curl -fsS http://localhost:8000/api/v1/utils/health-check/` to succeed.
   Done when the health check answers; if it does not within two minutes, stop
   and report the output of `docker ps`.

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
- A preview is not a test. Run the tests of the code you changed as well.
