# operations domain — agent context

**Owner:** Barrels platform (#2873, #2999). Health, readiness and the release checks, split out of the kernel `utils` package. Platform module (ADR-0077); no tables.

- Routes (prefix `/utils`, tag `utils`, unchanged): `POST /utils/test-email/` (key `operations.test_email.send`, elevated, in no default role; five a minute for each account; never log the address), `GET /utils/health-check/`, `GET /utils/ready/`. Deploy probes and monitors call these paths, so never rename them.
- `schema_release.py` and `rollback_preflight.py` run from `scripts/prestart.sh` (`python -m src.operations.…`) before migrations; `/utils/ready/` applies the same `is_ahead` rule. Their tests are in `tests/operations/`.
- `src/utils` keeps only plumbing with no business logic.
