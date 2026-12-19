"""Drafts awaiting a second person (issue #4445, epic #4459).

Owner: Barrels Grenada platform module; GMS owns the data it lists (ADR-0033).
A read-only inbox over work other modules own. No tables, no permission keys of its own.

- Route: ``GET /approvals/org/pending`` (zone ``org``, organisation from
  ``X-Barrels-Organisation``). 403 unless the caller holds ``aviationmet.tafs.check`` or
  ``aviationmet.warnings.check`` in the organisation, or ``cap.alert.approve`` with
  ``cap.alert.read``; each source then lists only the kinds the caller holds.
- Source registry rule (ADR-0077): this module imports no product module. A product installs
  one source from its manifest ``registrations`` (``src/aviationmet/approval_source.py``,
  ``src/cap/approval_source.py``); ``sources.py`` is the registry. A new two-person product
  adds a source and an ``ApprovalKind``, never an import here. Sources run at
  ``src.database`` import, so they import heavy modules inside the function.
- A source returns only what the caller may approve, never the caller's own drafts (even where
  the product lets an author approve their own work), filters, orders and limits in SQL.
  The service merges, sorts newest first, cuts to ``limit`` (1 to 100) and resolves author
  names in one ``user`` query.

Tests: ``tests/approvals/``, ``tests/test_module_boundaries.py``, ``tests/test_permission_matrix.py``.
"""
