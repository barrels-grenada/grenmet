# requests domain — agent context

**Owner:** Barrels platform; first organisation is the Grenada Airports Authority (#1892). Requests the public sends to an organisation's site, and the staff inbox that answers them. Contract: `docs/api/requests-reference.md`.

- **Kinds are code, not data.** `kinds.py` holds the typed fields of each kind; `RequestKind` and the site's form (`apps/web/mbia/src/lib/request-kinds.ts`) list the same ones. There is no form builder. Filming, late opening and cold storage end with a decision (`APPROVAL_KINDS`) and need `requests.requests.approve`.
- **Public routes reuse the contact form's parts**: site key, `accepts_contact`, Turnstile policy and inbox (`organisations.sites`), `require_turnstile`, `enqueue_email`. Do not write a second one. They answer 404 unless the organisation has the `requests` entitlement; a kind also has to be open in the settings. A new organisation has none open.
- **Never confirm a reference or an email.** The lookup is one query on both and one refusal. It answers the state and its date only.
- **Mail to a sender never repeats what the sender typed**: anybody can type a stranger's address. The staff notice holds the kind and reference only. At most 5 confirmations a day go to one address.
- **States** change only through `transitions.py`; each route names its own key. `start` refuses a closed request because reopening has another key.
- **Assistance requests can say something about health.** They are missing from every list and are 404 without `requests.assistance.read` (`service.visible_kinds`). The form asks for the kind of help and never for a condition.
- **Personal data** lives in `request` (name, email, phone, details), `request_event.text` and `found_item.handed_over_to`. `privacy._remove` is the one place that clears it. A new personal field goes there, in `export_person` and in the excluded columns of `audit.py`.
- **Retention**: details go `retention_days` after closing (default 180, 90 to 730, per organisation), and from a request untouched for 730 days. Job `remove_expired_request_contacts`, daily 04:20 UTC.
- **Account deletion** clears requests sent from the account's address only when that address was verified.
- No API key reaches this product (`NO_API_KEY_PRODUCTS`).

Out of scope so far: uploads, text messages, payments, staff screens.

## Tests

`tests/requests/`; organisation boundaries in `tests/test_cross_tenant_access.py`.
