# approvals AGENTS.md

Inbox of drafts waiting for a second person (#4445, epic #4459). Read only, nothing stored.

## Owners and scope

- Platform module, tier `high`, no tables, no permission keys of its own. It imports no product module (ADR-0077).
- One route, `GET /approvals/org/pending` (zone `org`, organisation from `X-Barrels-Organisation`; 403 unless the caller holds `aviationmet.tafs.check`, `aviationmet.warnings.check`, or `cap.alert.approve` with `cap.alert.read`). Each product installs a source from its manifest's `registrations` (`src/<product>/approval_source.py`, registry `sources.py`); the source applies the product's own key and query.

## Invariants

- A source returns only what the caller may approve: `aviationmet.tafs.check` (TAF and AMD drafts), `aviationmet.warnings.check` (aerodrome and wind-shear drafts), `cap.alert.approve` plus `cap.alert.read` (CAP alerts in SUBMITTED). A kind the caller cannot approve is absent, never an error.
- The caller's own drafts are always left out, even where the product lets an author approve their own work (CAP, or aviationmet with `require_second_person` off).
- Filter, order and limit in SQL inside each source; the service merges, sorts newest first and cuts to `limit` (1 to 100). Author names come from one `user` query.
- A new two-person product adds a source and an `ApprovalKind`; never add a product import here.

## Tests

`tests/approvals/`, `tests/test_module_boundaries.py`.
