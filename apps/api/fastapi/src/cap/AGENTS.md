# cap domain — agent context

**Owner:** GMS operational service (warnings). Barrels maintains the code; GMS owns warning policy and thresholds. Ported from WMO's cap-composer.

Routes: authenticated `/api/v1/cap/*` and `/api/v1/cap/hazard-profiles/*` (all but `/draft` are served by `src/hazard_library`, as are `/cap/ibf/*`); **public, unauthenticated** `/api/cap/*` (`public_router`, no `/v1`).

This file holds the rules in short form. How each part works (layout, mechanics, keys, tests) is in
[`docs/api/cap-reference.md`](../../../../../docs/api/cap-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Invariants

- **Lifecycle (ADR-0023):** `DRAFT` → `SUBMITTED` → `APPROVED` → `PUBLISHED` → `EXPIRED`/`CANCELLED`, only through the `transitions.py` table. Publish needs `APPROVED` and an `approve` audit event; the author may approve their own only while the `cap` approval policy sets `allow_self_approval` (default true for GMS, else 403 `CAP_SELF_APPROVAL_NOT_ALLOWED`); a self-approved warning publishes at once and stays `review_pending` until someone other than the author with `cap.alert.review` marks it reviewed (ADR-0023 amendment, 2026-12-20). Editing a Submitted/Approved alert resets it to `DRAFT`. `emergency_publish_alert` is the only bypass (reason required, audited): **never add another.**
- **A false warning must always be cancellable:** every default publish holder also holds `cap.alert.cancel` and `cap.alert.expire` (a test fails otherwise). Emergency publish and cancellation are never blocked by a schema mismatch or a signing failure; they go out, are audited and alert the duty supervisor. Test, Exercise and cancellations are exempt from the `expires` and area rules (not from the coordinate check).
- **Permission keys:** each action checks its own key; approve/publish/cancel/expire/emergency holders are privileged for MFA. A key split copies every holder of the old key so nobody gains or loses access.
- **Public feeds** expose only published, in-scope `status == Actual` alerts, filtered in SQL (`/api/cap/warnings` keeps labelled Test/Exercise by contract). Public views leave out staff fields. Invalidate the `cache.py` keys after any publish or withdraw.
- **Before a normal publish:** valid CAP 1.2 schema (else 422), `expires` on every info block of an Actual Alert or Update and an area when it is also public (these two block emergency publish too), no Actual message except a Cancel when `ENVIRONMENT` is `staging` (blocks emergency publish too), coordinates in range (always), signature verified when signing is on (else 503, nothing sent). Never mark a signing failure inside the XML. Never commit a key.
- **Imports:** malformed XML and any DTD are refused (400); anything else non-conforming is stored and flagged, and publishing one needs `confirm_imported: true`. Every feed, import and webhook fetch goes through the SSRF guards (https, public addresses only, no redirects, size cap). Errors and failure records hold a class name or status, never URLs, provider text or recipients.
- **Webhooks:** the wire format is frozen. `tests/cap/test_webhook_wire_format.py` is what GMS partners receive, and changing it needs an owner decision. Secrets are sealed, returned once on create, never in reads.
- **Pictures (#4738):** the worker skips pictures while one picture job is RUNNING and fresh, leaving places for messages. The PDF and the saved copy of active warnings also write to storage and are still claimed as messages. Redraw jobs carry the `standing` key. Public picture links return 404 for a mismatched key or, once the warning is over, a missing key or no recorded success (`pictures.known_out_of_date`). The automatic check skips warnings last changed more than seven days ago.
- **No transaction while files are drawn or written (#2842):** the PDF, the pictures (each round of `_draw_and_store`), the saved copy and the wis2box hand-off read what they need, then `end_transaction(session)`, then draw and write; the dispatcher has committed RUNNING already (no row lock) and still loads the job again when a handler fails. A new handler that writes storage does the same; `tests/cap/test_publish_no_open_transaction.py`.
- **The PDF never fails on its look:** `pdf.render_warning_pdf` asks `src/warning_sheets.py` for the sheet and writes the plain page when that raises.
- **Side effects** (PDF, images, map, webhooks, email, push, wis2box) run as worker jobs with retries, never inline in a request. Never queue a job for a channel with no publisher.
- **Email delivery** follows the mail rows after the job succeeds, and only a failed job can be retried from the desk.
- **wis2box hand-off** (`publish/wis2_channel.py`, #913): queued only while `WIS2BOX_CAP_TOPIC_HIERARCHY` and a wis2box storage target are set (`tasks.wis2box_enabled`), only for Actual, Public Alert, Update and Cancel messages that are not imported. The job writes nothing once a later Update or Cancel that names this one was handed over (also on a retry by hand) and waits while that is running; an Update or Cancel names every earlier unexpired message of its warning (`service._earlier_messages`: direct message first, only what our own rows say an Update replaced, at most 25 read; ADR-0056, with the gap to close before switching on). The owner's decision of 30 Oct 2026 stands: WIS2 publishing starts once the local wis2box is live. A warning whose sender differs from the configured CAP sender is not handed over and is reported as a failed hand-off (permanent, not retried); changing the sender therefore stops the hand-off of updates and cancellations of warnings already out until they are handled by hand. It writes the stored XML as one file, never changes the bytes, and checks the document states the same identifier, status, scope, message type and sent time as the row. An error marked `"permanent": True` in its `PublishError` is not retried (the only such channel). Open decision for GMS: alerts imported from another sender (`import_source` set) are left out of WIS2 until the service decides otherwise (ADR-0056).
- **GMS alerts are green only (ADR-0051);** yellow, orange and red are CAP warnings raised through `escalation.py`. One draft per raise; a published warning blocks a new raise until expired or cancelled. The matrix colour is a guide: a different colour needs `override_reason`.
- **GMS policy:** don't change thresholds, wording policy, dissemination targets or the hazard catalogue without GMS approval and a reviewed code change (snapshot `tests/cap/fixtures/gms_catalogue.json`), never in the web app. Escalation wording is a first draft that GMS signs off.
- **Audit:** dissemination entries and post-event reviews are append-only and audited; webhook, settings and delivery-retry changes are audited too.
- **Licences:** OASIS terms (MIT) and OCHA icons (CC BY 3.0 IGO) keep their notices in `standards/NOTICE-cap-oet.md`; a page showing an icon shows the credit. The warning map draws the credit for its boundaries (`basemap/NOTICE.md`). Add an SVG only within the element allow-list.

## Module boundaries
Imports point one way: `common` and `mapping` ← `public_queries` and `admin_lists` ← `service`. Never import `service` from those modules. Tests patch `service.invalidate`, `service.public_warnings` and `service.public_latest_active`, so the lifecycle functions that call `invalidate` stay in `service.py`, and nothing in `public_queries.py` may call `public_warnings` or `public_latest_active` itself: a patch on `service` would not reach it. A change to a group in `service.py` first moves that group to its own module, with no behaviour change (reference: Splitting `service.py`).

## Read before you change

| Area | Reference section |
| --- | --- |
| Which file does what | Layout |
| `transitions.py`, publish, approve, cancel, expire, Issue Update, permission keys | Lifecycle and permission keys; Key splits |
| `public_queries.py`, `cache.py`, public routes | Public feed scope; Expiry; Public views, fetches and feed URLs |
| `xml.py`, `xsd.py`, `validation.py`, `sign.py` | Schema check; XML signing; Pre-publish rules |
| Imports, feeds, `safe_fetch.py`, settings | Imports; Public views, fetches and feed URLs |
| Webhooks, `src/cap/publish/`, email and push channels | Webhooks; Publish pipeline and webhook wire format; Delivery view and retry |
| `escalation.py`, `profile_draft.py`, `risk_matrix.py`; profile definitions and the impact-based matrix (`ibf_suggest.py`, `ibf_router.py`) are in `src/hazard_library` (import it directly: `cap` keeps no shims; `cap.library.*` keys are declared there) | Raise to warning (escalation); Impact-based matrix and hazard profiles |
| `event_terms.py`, `event_icons.py` | OASIS event terms and icons |
| `dissemination.py`, `delivery.py`, `events.py` | Dissemination log and post-event review; Delivery view and retry; Integration events |
| `catalogue.py` | GMS policy |

## Tests
`tests/cap/` (state machine, validation/XML/geo, signing, feeds, public scope, PDF, images, pagination). The schema has two suites: `test_cap_xsd_corpus.py` (every real shape conforms) and `test_cap_xsd_refusal.py` (non-conforming documents are refused).

## Related
ADR-0023 (approval gate, current), ADR-0013 (bulletin linkage), ADR-0007 (CAP-XML, audit, feeds), ADR-0089 (signing), `docs/internal/warning-operations.md`, `docs/operations/gms-products.md`, `docs/api/cap-webhooks.md`, `docs/archive/fastapi-cap-audit.md`.
- **Feeds and imports fetch with no transaction open (#2842):** `import_feed` and `import_alert` (source `url`) call `end_transaction(session)` before `_fetch_document`; `tests/cap/test_feed_fetch_no_transaction.py`. The guard `tests/test_no_outside_calls_in_transaction_guard.py` finds the obvious next call to an outside service made with a transaction open, not one hidden in a helper or a later one in the same function.
- **A look at a feed counts as complete** (its new ETag is kept) only when each entry was stored or is itself at fault. When the source of an entry or the database did not answer, the old ETag stays and the next look reads the feed again.
