# ADR-0090: The entry point owns the commit; services only flush

**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-23

## Status

Accepted 23 Dec 2026 (#2597), proposed 21 Dec 2026. The lead of Sprint 4, an agent,
accepted it on the owner's general instruction to decide technical questions that can be
undone. The owner delegated the choice on 14 Dec 2026, and the direction was set that
day: one unit of work per request and per worker job, services only flush, the commit
runs before the response. This record adds how it is done and how it is checked. Related:
[ADR-0026](0026-platform-reliability-primitives.md) (outbox),
[ADR-0032](0032-canonical-observation-store-and-publish-gate.md) (observation store),
[ADR-0077](0077-module-boundaries.md).

## Context

A service that commits its own work saves half of a request when a later step fails.
The caller cannot undo it, and often nobody is told.

Measured on `dev` on 21 Dec 2026, the way the test below counts: 785 commits; 253 are in
47 entry-point files (routers, jobs, worker) and 532 in 491 functions of 158 other files.
The change that adds this record gives one of the 532 its reason, so the list starts at 531.

Two cases put a wrong or missing reading at risk, both in eRegister:

- Accepting a SYNOP committed each element on its own, so a failure midway left new and
  old values mixed for the hour.
- Correcting an observation commits the register and then holds the old WIS2 file in the
  other database. A crash between the two left the replaced reading queued.

Whether either has happened in production is not known. Both are fixed (#4589, #4590).

Three more were fixed when this record was accepted:

- The Update of a warning was saved before its entry in the audit trail.
- A CAP feed that failed was marked without undoing first. That kept what was half done,
  and after a database error the marking failed too and stopped every feed behind it.
- A roster period was saved before the first line of its history.

FastAPI runs the exit code of a `yield` dependency after the response is sent (default
scope, since 0.118). A commit there can fail after the client was told it worked.

## Options considered

1. **The entry point commits, in the open (chosen).** The route handler, worker job or
   outbox runner calls `commit()` once, before it returns. Easy to read, no hidden
   behaviour, and a failed commit is an error response.
2. **`get_db` commits by itself.** Less to write, but it either commits after the
   response or needs `scope="function"` on every session alias, and it would change
   every existing route at once.
3. **Services keep committing, behind one service call per route.** No migration, but
   the rule cannot be checked and does not cover a service called by another service.

## Decision

1. **One commit per unit of work, made by the entry point.** A unit of work is one
   request, one worker job, or one item of a job that handles items separately (a queue
   row, a station, a feed entry). The loop that takes the items is the entry point
   wherever it lives, and so is a command.
2. **Services only `flush()`**, when they need an ID or a constraint check. A step that
   may fail without failing the whole unit runs in a savepoint (`begin_nested()`). The
   one exception is `end_transaction` before an outside call (rule 4).
3. **No automatic commit** in `get_db` or any other session dependency.
4. **What must survive the error that follows keeps its own commit**, and says why with
   `# commit: <reason>` on its line or in the comment directly above:
   - an ended session (revoked, or a replayed refresh chain) and a spent challenge or
     one-time code;
   - the audit row of a refusal;
   - a rate-limit or wrong-code counter;
   - one item of a loop that handles items separately.

   On a path that ends in an error, making one of the first three flush-only is a security
   fault: the refusal would roll it back. When the request succeeds, they commit with the
   change they belong to: `rotate_session` revokes the old session in the same commit as
   its successor, so the chain cannot fork (#2193).

   A commit also saves everything flushed before it on that session, so such a step runs
   before any other write (`docs/security.md`, "Session lookup commits inside a read"), or
   on its own session. A second session must not need a row the first one has locked: it
   would wait on it. Ending the transaction before an outside call goes through
   `db_io.end_transaction` (#2596). Never commit inside `idempotency.run_idempotent`: the
   key would be saved without its response.
5. **Two databases are two units of work.** eRegister and the application database
   cannot share a transaction. Order the two commits so a crash between them leaves the
   safe half: an audit row before the register commit (#4263); a follow-up such as a
   queue row after it, safe to repeat. Read the register again before anything that
   cannot be undone, such as delivering a WIS2 file.
6. **Side effects go through the outbox** in the same transaction as the change
   (ADR-0026), except an email that carries a live way into an account, such as a sign-in
   code (`docs/security.md`) or a password-reset link. Its row would keep that secret where
   anyone who can read the database or a backup could use it, so it is sent straight from
   memory after the commit. A booking's own code and manage link open one booking, not an
   account, and are queued today. A handler never commits the session the runner gives it;
   one that writes to another database commits that one and is safe to repeat.
7. **Existing services change when they are touched**, not in one sweep. Partial saves
   that can lose data or send a wrong value come first; those listed on #2597 are fixed.

## How it is checked

`apps/api/fastapi/tests/test_commit_ownership.py` reads `src/` and counts the commits
outside entry-point files that give no reason. Today's cases are listed per function in
`tests/snapshots/commit_ownership_allowlist.json`. The list may only shrink: a new commit
fails, and so does an entry higher than the real count. Entry-point files are known by
name (routers, jobs, `worker/`, the outbox runner). A loop or a command that lives anywhere
else gives its reason like any other commit.

It does not see a handler that commits twice, a helper that commits inside an entry-point
file, `end_transaction` in a service, or a commit written as SQL text.

## Consequences

- A route that calls several services saves all of it or none of it, except what a
  reasoned commit or `end_transaction` already saved.
- The list starts long, so for some time both styles exist. A service that still commits
  must not be called in the middle of a unit of work.
- A converted service needs every caller to commit. Forgetting it loses the write
  silently, so converting a service includes a test that reads the row back from a
  second session. When the service ends a session, spends a code or records a refusal, a
  second test does the same after the refusal.
- Longer transactions hold row locks longer, so outside calls stay out of them (#2596).
