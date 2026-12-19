# commerce domain — agent context

**Owner:** Barrels platform. Shared Commerce core for Shop Keeper and Salesbus (ADR-0063). Read ADR-0063 before changing it.

## Built (slices 0 and 1)
- Schema `commerce`:
  - `product`: name unique per organisation, `base_unit`, `zero_rated` (default false), `favourite_position` (NULL = not a favourite, >= 1).
  - `price`: history in integer minor units, XCD, `effective_from`.
  - `product_unit`: a way of counting a product (for example a case of 24) with an optional barcode. Client-supplied `id` (primary key), barcode unique per organisation.
  - `settings`: one row per organisation (VAT registration off by default, `standard_rate_bp` 1500, registration number). Absent row means the defaults.
- Routes `/api/v1/commerce/org/...`:
  - products: list, get, create, `PATCH` (zero-rated), prices (add, list);
  - favourites: `PUT`/`DELETE` on a product, `GET /favourites`;
  - units: `POST` (client ID; same body returns 200, different body 409 `id_reused`), `GET`;
  - `GET /barcodes/{barcode}` (product and unit in this organisation);
  - `GET`/`PUT /settings`.
- Keys (organisation-bound, ADR-0044):
  - `commerce.sell`: reads of products, favourites, units, barcodes and settings; recording and reading sales.
  - `commerce.sales.void`: voiding a sale.
  - `commerce.catalogue.manage`: product, price, unit and favourite writes.
  - `commerce.settings.manage`: saving settings.
  - Owners and admins hold them implicitly. No role bundle grants them yet.
- Access uses `grants.has_org_permission` (`dependencies.py`), which also requires the `commerce` entitlement row. `commerce` is in `entitlements.PRODUCTS` (#3616), so the admin App access list offers it; it is in `NO_API_KEY_PRODUCTS`, so it has no API-key scopes (ADR-0029). Enabling `salesbus` or `shopkeeper` also enables `commerce` in the same transaction and audit (`BUNDLED_WITH`); switching the app off leaves `commerce` on.
- Writes that create something require `Idempotency-Key` (ADR-0026). Units, sales and voids also take a client ID.
- **Sales (online MVP, #2667; full design #2517):** `sales.py`. Tables `sale` (client-ID key, per-organisation `receipt_number` from `receipt_counter`, kind `sale`/`void`, totals, cash tendered and change, `request_hash`) and `sale_line` (product unit or custom amount, quantity, unit price charged, VAT rate). Routes: `POST /sales`, `GET /sales?date=` (one Grenada day, net total, voids subtract), `GET /sales/{sale_id}`, `POST /sales/{sale_id}/voids`. Selling needs `commerce.sell`; voiding needs `commerce.sales.void`. No stock movement yet: sales are not wired to the stock ledger in `src/stores/stock.py`.
  - Prices: the till may override the catalogue price (MVP); each unit line also stores `catalogue_price_minor` at sale time, so an override is visible. Custom amounts carry the till's price.
  - VAT is always server-derived: 0 unless VAT registered, 0 for a zero-rated product, else the standard rate (custom amounts too). A line whose `vat_rate_bp` differs is 400.
  - Ceiling: a sale total, a line total and the cash given are at most 1,000,000,000 minor units (10 million XCD, `MAX_SALE_AMOUNT_MINOR`).
  - Voids: a reversal sale with negated lines, `created_by` = who voided, optional `void_reason`. A sale voids once; a void cannot be voided. Trigger `sale_void_matches` refuses a void that is not the exact negative of a sale of the same organisation. A void is dated when it is made (it counts on that day's total); this is an accounting choice the owner can change.
- **Shop Keeper app sessions (slice 9):** `get_commerce_org_context` (`dependencies.py`)
  admits an account session, or a `shopkeeper` app session (`app.shopkeeper.access`). An app
  session also needs the organisation entitled to `shopkeeper` (`org.organisation_app`), or it is
  refused with 403. Any other app's token is 401.
- `GET /api/v1/commerce/me/organisations` (`me_router.py`, `commerceListMyOrganisations`): the
  caller's own active memberships in active organisations entitled to commerce, with the role.
  An app session sees only organisations also entitled to `shopkeeper`. Names no other organisation.
- VAT: `vat.py` is pure integer arithmetic. Line VAT is round(price x rate / (1 + rate)), half up. Receipts show none unless registered and not zero-rated. Sale lines store the VAT shown on the receipt.

## Salesbus MVP (#2669)
Moved to its own module `src/salesbus` (#2996); see `src/salesbus/AGENTS.md`. Commerce keeps the shared parts: the `commerce.vans.*` and `app.salesbus.access` keys, `require_commerce_permission(..., apps=...)`, `CommerceCatalogueReader`, and the product, price and unit reads. Commerce never imports `salesbus`. The details below are unchanged.
- Own files in `src/salesbus/` (models, schemas, service, router, constants); mount `salesbus.org`, prefix `/commerce/org/salesbus`. Tables `commerce.salesbus_route`, `_route_stop`, `_run`, `_visit`, `_visit_line`, all with `organisation_id`.
- Keys (organisation-bound): `commerce.vans.manage` is the office (create routes, see every run); `commerce.vans.drive` is the driver (start and work runs assigned to them: `driver_user_id`, others are 404, starting another driver's run is 409). Owners and admins hold both. Role bundle `commerce-van-driver` = drive + `commerce.catalogue.read` (product, price and unit reads), granted by an owner or admin (`commerce.team.manage`); never default or self-service.
- A stop names an `org.contact` of the same organisation or is free text (`label` always kept). One run per route per Grenada date (`POST /runs` again returns it, 200). One visit per stop per run (409).
- Visits: client `id`; same body (SHA-256 of the canonical body plus run) returns the stored visit (200), different body or an ID used elsewhere is `id_reused`. Arrival must be within 12 hours of the run's local date (422). Lines copy `units_per_unit` from the unit.
- `GET /runs/{id}/summary` is computed in SQL from the visits; `sales_total_minor` equals the sum of every line. No stock movement yet (not wired to the stock ledger in `src/stores/stock.py`).
- App sessions are default-deny per route (#2670): `require_commerce_permission(*keys, apps=...)` needs an explicit `apps` set (account sessions always pass). `shopkeeper` reaches the till, catalogue, settings and product reads; `salesbus` only `/commerce/me/organisations`, product/price/unit reads (`CommerceCatalogueReader`) and the Salesbus routes. A new route must pick its apps. Both need the app's role (`app.<key>.access`) and an organisation entitled to that app. Tests: `tests/salesbus/test_salesbus_session.py`. App: `apps/pwa/salesbus`.
- Tests: `tests/salesbus/test_salesbus.py`, `test_salesbus_tenancy.py` (own `OPERATIONS` inventory; `test_tenancy.py` skips the Salesbus prefix).

## Invariants
- Every query filters on `organisation_id` in SQL. Another organisation's object is 404, never 403. A client ID that exists in another organisation is `id_reused` (409), with the same message as a different body; a composite key would close that (accepted risk, PR #2532).
- Unit insert maps only the named constraints: the client-ID primary key to `id_reused`, the barcode constraint to barcode-taken, and a missing product to 404. Any other error propagates.
- `price`, `sale` and `sale_line` are append-only: triggers `price_append_only`, `sale_append_only` and `sale_line_append_only` refuse UPDATE, and refuse DELETE unless the organisation is gone (erasure cascade).
- A sale total is the sum of its lines (`quantity x unit_price_minor`, checked in the database) and the cash given must cover it. A repeat of a sale client ID with a different body is `id_reused`.
- `effective_from` is within 1 year back or 5 years ahead (422). A second price at the same instant is 409.
- `price.created_by` has no foreign key, so user erasure never updates a price.
- Money: integer minor units, 0 to 10^10, XCD. Strict wire types.
- Barcodes: 4 to 32 characters of letters, digits, dots and dashes (`BARCODE_PATTERN`, shared by the schema and the path).
- No superuser bypass. Services flush; routers commit.

## Not built yet (ADR-0063 section 7)
Stock ledger, till sessions, offline sales and cash-up, credit, devices, links and trade documents, support grants, role bundles for the shop (`commerce-van-driver` is the only commerce bundle). The `shopkeeper` app is registered in `src/auth/apps.py` (default role `shopkeeper-member`).

## Decisions for the owner (allowed today)
- VAT registration can be saved without a registration number.
- Duplicate favourite positions are allowed (the grid breaks ties by name).

## Tests
`tests/commerce/`: routes and price rules (`test_catalogue_routes.py`), units and barcodes (`test_units_barcodes.py`), favourites and settings (`test_favourites_and_settings.py`), key enforcement (`test_permissions.py`), VAT arithmetic and property tests (`test_vat.py`), tenancy inventory and a cross-organisation case per `/commerce/org` operation (`test_tenancy.py`; add a row to `OPERATIONS` for each new route), trigger and erasure cascade (`test_price_append_only.py`), the picker and app-session rules (`test_shop_session.py`), sales, voids and day totals (`test_sales.py`).
