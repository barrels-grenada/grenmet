"""Aviation met (ADR-0079 decision 5, issue #2884). Notes for anyone changing it.

The Met desk's regulated products. First slice: aerodrome warnings and wind-shear
warnings (ICAO Annex 3 sections 7.3 and 7.4), with their second-person check and
transmission log. The airport forecast lifecycle follows.

- Organisation scoped: entitlement ``aviationmet``, routes in the ``org`` zone
  only, each behind one ``aviationmet.*`` organisation key; no superuser bypass;
  every lookup filters on the organisation in SQL. GMS owns the data (ADR-0033).
- Tables in the ``aviationmet`` schema (migration ``2026-12-09_aviationmet.py``):
  ``warning`` and ``transmission``. A warning is stored as structured data;
  ``rendering.py`` writes the text form from it, and the text sent is kept on the
  record at issue. IWXXM and CAP come later from the same record.
- Lifecycle (``transitions.py``): draft, checked, issued, then cancelled or
  expired. Only a draft is edited. A second person checks it (not its drafter);
  the issuer is never the checker. Every status write is in ``transitions.py``.
- Issue, amendment, cancel and expiry each publish one integration event (``events.py``;
  ``aviationmet.aerodrome_warning_issued``, ``…_cancelled``, ``…_expired`` and the
  same three for ``wind_shear_warning``), in the caller's transaction. Issue and
  cancel also write one transmission-log row. The event key is
  ``<warning id>:<issue|cancel|expire>``, so a repeat adds nothing. The ops
  picture (``opspicture``, #2887) consumes all six. The old plain ``met.*`` topics are gone; nothing read them.
- Expiry: the worker job ``expire_warnings`` (every five minutes) calls
  ``service.expire_overdue``; listing active warnings also filters on the time.
- Amendment: ``service.amend_warning`` copies an issued warning into a new draft
  (``supersedes_id``; one open amendment per warning, key
  ``aviationmet.warnings.amend``). Issuing the amendment marks the old warning
  ``superseded`` and publishes ``…_amended`` (instead of ``…_issued``) with the
  superseded id. Kind and aerodrome stay fixed. The check and issue rules are unchanged.
- Not built yet: recipients and real channels (GMS has
  not given thresholds or recipients), the eRegister observation lookup,
  forecast verification, IWXXM and CAP rendering. The web desk (#2885) is built:
  `apps/web/gaa-admin/src/components/aviationmet/warnings-desk.tsx`, served at
  `/wxproducts/warnings`.
"""
