# operations domain — agent context

**Owner:** Barrels platform (#2873, #2999). Health, readiness and the release checks, split out of the kernel `utils` package. Platform module (ADR-0077); no tables.

- Routes (prefix `/utils`, tag `utils`, unchanged): `POST /utils/test-email/` (key `operations.test_email.send`, elevated, in no default role; five a minute for each account, five attempts an hour to each mailbox from all senders (`TEST_EMAIL_MAILBOX_LIMIT`); a failed send answers 502 and logs the account and error class; never log the address), `GET /utils/health-check/`, `GET /utils/ready/`. Deploy probes and monitors call these paths, so never rename them.
- `schema_release.py` and `rollback_preflight.py` run from `scripts/prestart.sh` (`python -m src.operations.…`) before migrations; `/utils/ready/` applies the same `is_ahead` rule. Their tests are in `tests/operations/`.
- `histories.py` is the only Python list of the six Alembic histories. The main history keeps its release record in three tables of its own, which released images read, so never add another history's rows there. The other five share `public.schema_history_release` in the main database: `ahead-others` names the ones prestart skips, `record-other <name>` writes one history's record right after its own upgrade and never removes a revision or a floor. A database is ahead only when it holds a revision that this image does not ship.
- `src/utils` keeps only plumbing with no business logic.
