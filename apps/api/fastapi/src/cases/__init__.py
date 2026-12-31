"""Case engine (ADR-0069, issue #1877). Notes for anyone changing it.

One engine for several programmes; only ``safety`` is built. Each programme is its
own product (``entitlements.PRODUCTS``) with its own organisation keys, and is a
path segment: ``/cases/org/{programme}/...`` (kebab-case). ``dependencies.py``
resolves the programme, then checks membership, the programme's entitlement and
the key ``<programme>.<suffix>``. A programme that is not a product is 404. No
superuser bypass.

- Tables in the ``cases`` schema (migrations ``2026-11-26_cases.py`` and
  ``2026-11-26_cases_investigation.py``): ``risk_grid``, ``counter``, ``case``,
  ``risk_assessment``, ``action``, ``contributing_factor``, ``investigation``,
  ``investigation_factor``, ``factor_seed``. Every table carries
  ``organisation_id`` and ``programme``; children point at their case with a
  composite key on all three. ``programme`` is text with a check.
- Risk (``risk.py``): the default grid is the ICAO Doc 9859 example (5 by 5, index
  such as ``4B``); an organisation may set its own levels and bands. A band's
  meaning is fixed: acceptable, tolerable, intolerable. An assessment copies the
  labels and band it was made with and is never changed.
- Acceptance: only the latest residual assessment, only when tolerable, only with
  ``<programme>.risk.accept``, and never by the person who assessed it. Intolerable is never accepted (also a database
  check).
- Closing (``service._check_may_close``): every action verified, and the latest
  residual risk acceptable, or tolerable and accepted; or ``no_risk`` with a
  reason, refused once any risk above acceptable was assessed. An initial
  assessment above acceptable, newer than that residual, asks for a new residual first. After a reopening
  (``reopened_at``) the residual risk must be assessed again. Closing and reopening need ``<programme>.cases.close``; verifying an action needs ``<programme>.actions.verify``; closed cases are locked.
- Status moves go through ``transitions.py`` (case, action and investigation tables).
- Corrective actions: an owner (active member), a due date, open to done to
  verified; the owner is notified (``cases.action_assigned``). Whoever is or
  was the owner, or ever marked it done (``doer_ids``, kept when it is opened
  again), may not verify it. What the checker checks is fixed while it is done.
  An earlier owner who never worked on it (not in ``worker_ids``) is taken out of
  ``doer_ids`` by a statement of somebody without a part in the action
  (``service.correct_owner``), and is back in it once that somebody owns the action or
  marks it done. The statement stays in ``owner_corrections``.
- Versions: every change takes an optional ``expected_updated_at``. Lock the case,
  then its child, compare before any write (``_check_version``) and set
  ``updated_at`` with ``_next_version``, also when only links change; ``onupdate``
  alone can repeat a value. A version covers its own row only; a
  decision also takes ``expected_case_updated_at`` (``_check_case``). Keep microseconds on
  the wire (``schemas.CaseTimestamp``).
- Reads: ``current_risk``, late actions and the urgent order are SQL in
  ``list_cases`` and Python in ``CaseDetailView.summary``; change both. ``work.py``
  counts what waits for the caller with the same rules as ``may_verify`` and
  ``may_decide``. Names go through ``shown_names``; ``/members`` never shows an email
  address, a role or a key.
- Investigation (one per case, ADR-0069 decision 5): written as a draft while the
  case is investigating; submitted by a writer (needs what happened, at least one
  answered why, a root cause); approved or returned with a reason by a ``<programme>.investigation.approve``
  holder who did not submit it. Approved and not-needed investigations are read-only;
  reopening the case returns them to draft. Contributing factors are an
  organisation's programme list (seeded from ICAO Doc 9859 categories on first read),
  managed with ``settings.manage``; reads never write (suggestions until the first
  write seeds the list). Creator, editors and submitters may not approve or return
  (``editor_ids``). Moving to ``actions`` needs an approved or not-needed investigation;
  the waiver (not needed) needs a reason, the investigation approval key and an empty draft. Decided
  investigations keep the factor names of approval. Reopening resets the draft.
  Investigation text is audited as sensitive.
- A case may name the record it came from (``source``, ``(kind, id)``); the
  reporter must be able to see it (``src/organisations/record_links.py``). ``cases.case`` is
  registered for other domains.
- Overdue reminders (``overdue.py``, job ``remind_overdue_case_actions`` in ``jobs.py``,
  11:30 UTC daily): the owner of each open action past its due date is notified through
  ``notifications`` (``cases.action_overdue``), and holders of ``<programme>.actions.verify``
  too once it is 3 days overdue (``cases.action_overdue_approvers``). One notification per
  action, person and day (dedupe key), so reruns are silent. Done and verified actions,
  closed cases and suspended organisations are skipped; each organisation commits alone.
- The overdue sweep must filter confidential cases once ADR-0069 decisions 2 and 9 land.
- Not built yet: confidential cases and reporter protection (grant-only confidential
  keys, ADR-0069 decisions 2 and 9), the hazard register,
  indicators, audits, the other three programmes, operations log posts.
"""
