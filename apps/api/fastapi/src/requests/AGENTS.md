# requests domain — agent context

**Owner:** Barrels platform; first organisation is the Grenada Airports Authority (#1892). Requests the public sends to an organisation's site, and the staff inbox that answers them. Contract: `docs/api/requests-reference.md`.

- **Kinds are code, not data.** `kinds.py` holds the typed fields of each kind; `RequestKind` and the site's form (`apps/web/mbia/src/lib/request-kinds.ts`) list the same ones. There is no form builder. Filming, late opening and cold storage end with a decision (`APPROVAL_KINDS`) and need `requests.requests.approve`.
- **Public routes reuse the contact form's parts**: site key, `accepts_contact`, Turnstile policy (`organisations.sites`), inbox (`contact_forms.service.site_recipient`), `require_turnstile`, `enqueue_email`. Do not write a second one. The order of work is in `public_router.py`; keep it. They answer 404 unless the organisation has the `requests` entitlement; a kind also has to be open in the settings. A new organisation has none open.
- **Never confirm a reference or an email.** The lookup is one query on both and one refusal. It answers the state, the decision and the date only.
- **A lost answer is not a second request**: `request_key` is unique per site and answers the first reference, also after the form closed or a date in it passed. So checks that depend on today belong in `public.require_target`, not on the schema.
- **A flood never closes a form.** `public._pace` slows the mails and rings staff once an hour. Both happen under one lock for each organisation: without it two requests at once would share a minute, and one would be lost on the notice's unique key. Past `MAX_MAIL_WAIT` (4 hours) a request is stored without its two mails, so no flood leaves days of mail. An answer drops a confirmation that still waits (`mail.received_key`); closing and reopening drop every mail to the sender that is not sent yet, so a withdrawn approval never follows the refusal. A question drops no earlier question.
- **No sender waits long for a lock**: `public.LOCK_WAIT` (5 seconds) for each, then 503 and nothing stored. A new lock on the send route goes inside `public.submit`, after that limit is set.
- **Mail to a sender never repeats what the sender typed**: anybody can type a stranger's address. At most 5 confirmations a day go to one mailbox (`sender_hash`, counted under a lock), none to a suppressed address. The confirmation is not transactional, so a bounce or complaint while it waits stops it. All of it is `kind="broadcast"`: outside production only addresses on the test list get it. All mail goes through `mail.py`: the key of mail to a sender (`request:`) lets erasure find it, and the notice to the inbox has another (`request-notice:`), because that address can be typed as a sender's too.
- **`steps.py` tells a reader which steps are open**; a new rule in `service.py` that refuses a step goes there too. `tests/requests/test_steps.py` tries every step for real.
- **The history never claims a mail that did not leave**: the key of a step's mail holds the step's id (`mail._step_key`), and `mail.states` reads what became of it. Record the step first, then queue its mail.
- **States** change only through `transitions.py`; each route names its own key. After removal an approval is refused, because nobody can tell whose request it was; `reject` closes it. `start` refuses a closed request because reopening has another key.
- **Assistance requests can say something about health.** A question about one never points to the contact form, whose inbox others read; staff write how to answer. A reply route of its own comes with the staff screens. They are missing from every list and are 404 without `requests.assistance.read` (`service.visible_kinds`). The form asks for the kind of help and never for a condition. The kind stays out of the audit history, the staff mail and the bell, for every kind: naming the others would give this one away.
- **Personal data** lives in `request` (name, email, phone, details), `request_event.text`, and `found_item.description`, `disposal_note` and `handed_over_to`. After removal nothing about the sender is stored again. `privacy._remove` is the one place that clears it. A new personal field goes there, in `export_person` and in the excluded columns of `audit.py`.
- **Retention**: details go `retention_days` after closing (default 180, 90 to 730, per organisation; never longer than `promised_days`, what the form showed: the page sends it back as `retention_days`), and from a request untouched for 730 days. Job `remove_expired_request_contacts`, daily 04:20 UTC.
- **One person's data** (`requests.people.*`) is grant-only: owners and admins do not hold it. Keep both keys in `requests-privacy` and nothing else in it. Both routes ask for an account session with two-step sign-in.
- **Account deletion** clears requests sent from the account's address only when that address was verified.
- No API key reaches this product (`NO_API_KEY_PRODUCTS`).

Out of scope so far: uploads, text messages, payments, staff screens.

## Tests

`tests/requests/`; organisation boundaries in `tests/test_cross_tenant_access.py`.
