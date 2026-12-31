# carpark module — agent context

**Owner:** Barrels platform. Product module (ADR-0077, `src/module_layers.py`): the backend of Barrels Parking. The phone app is `apps/pwa/carpark`.

## What it owns
- An airport's car parks and how full each one is, recorded by staff by hand. Contract: `docs/api/carpark-reference.md`. No payment, fee, ticket or number plate.
- The database schema `carpark` in the main database: `car_park` and `fullness_record`. Every row carries `organisation_id`, and services filter on it in SQL.
- The entitlement `carpark` (no organisation has it by default), the `carpark.*` keys in `register.py`, and the sign-in key `app.carpark.access`, held through the role `carpark-member`. Parking roles inside an organisation: `carpark-attendant` (see and record), `carpark-manager` (the same, and add and change), `carpark-team` (give those roles).
- Who may use Parking, set in Barrels Admin: `access.py`, `admin_router.py`. It gives the parking role and the sign-in role together; `src/ticketing/onboarding.py` is the same idea for Scanner, kept apart so that either product can be removed.

## Invariants
- Imports the kernel and the platform, never another product (`tests/test_module_boundaries.py`).
- Every `org` route uses `require_org_permission(key, session_app="carpark")`: an account session or this app's session, an active member, the entitlement and the key. Another organisation is 404.
- "parking" is HR's word here (staff permits, `parking.permit.*`); this module is always `carpark`.
- `fullness_record` is append only: a correction is a new record, with the server's time. The highest `id` is the last one; the row lock on the car park keeps that order true.
- A record older than `service.CURRENT_FOR` (two hours) says nothing about now: the public answer is `level: null`, never the old level.
- A change of name, place or use ends what was recorded before (`outdated_up_to_id`): those records stay, but no answer shows them.
- Who recorded is cleared after 90 days (`jobs.py`, daily); the record stays, for analysis. A deleted account leaves its number, without a name, on its records until then.
- The public route shows a car park only when it is in use and `is_public`, and never says who recorded. `is_public` has no default in the database: a create without it is false.
- No organisation API key reaches it (`NO_API_KEY_PRODUCTS`). Allowing one is a decision, not a default.
- Services flush; routers commit (ADR-0090).
- A table with personal data needs an account deletion step in `register.py` and an entry in `tests/personal_data/map.py`.

## Tests
`tests/carpark/`.
