# carpark module — agent context

**Owner:** Barrels platform. Product module (ADR-0077, `src/module_layers.py`): the backend of Barrels Parking. Made by `scripts/product/new-product.mjs`; the phone app is `apps/pwa/carpark`.

## What it owns
- Routes `/api/v1/carpark/...`: `me/organisations` (the app's business picker) and `org/overview` (the first screen).
- The database schema `carpark` in the main database. It has no table yet: the first one comes with `models.py`, named in `register.py`. Every row carries `organisation_id`, and services filter on it in SQL.
- The entitlement `carpark` (the organisation has the product), the key `carpark.records.read` and the sign-in key `app.carpark.access`, held through the role `carpark-member`.
- `product.json`: what the command was given, so `scripts/product/remove-product.mjs` can undo it. Delete it once the product is real.

## Invariants
- Imports the kernel and the platform, never another product (`tests/test_module_boundaries.py`).
- Every `org` route uses `require_org_permission(key, session_app="carpark")`: an account session or this app's session, an active member, the entitlement and the key. Another organisation is 404.
- No organisation API key reaches it (`NO_API_KEY_PRODUCTS`). Allowing one is a decision, not a default.
- Services flush; routers commit (ADR-0090).
- A table with personal data needs an account deletion step in `register.py` and an entry in `tests/personal_data/map.py`.

## Tests
`tests/carpark/`.
