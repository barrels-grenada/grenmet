# Barrels Parking API reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-27

An airport's car parks and how full each one is, recorded by staff. Domain rules:
`apps/api/fastapi/src/carpark/AGENTS.md`. Every route starts with `/api/v1/carpark`.

## Switching it on

Off until both are done, in this order:

1. The organisation gets the entitlement `carpark`. Until then the staff routes refuse
   and the public route is 404.
2. A manager sets `is_public` on a car park. Until then the public list is empty.

## Levels

`spaces`, `nearly_full`, `full`, `closed`. A record counts for two hours. After that the
public answer is `level: null` and `recorded_at: null`; staff still see the last record,
with `is_current: false`. `age_seconds` is the age by the server's clock when it answered:
count from there, not from the phone's own clock.

When the name, the place or `in_use` of a car park changes, `level` is null until somebody
records again: an old level must not stand under a new name. The records stay.

## Routes

| Route | Key | Answer |
| --- | --- | --- |
| `GET /me/organisations` | signed in | the caller's organisations that have the product |
| `GET /org/car-parks` | `carpark.car_parks.read` | `car_parks`, and `can_record`, `can_create`, `can_update` for the caller |
| `POST /org/car-parks` | `carpark.car_parks.create` | 201; 409 when the name is taken or 50 car parks exist |
| `PUT /org/car-parks/{car_park_id}` | `carpark.car_parks.update` | replaces the details; 409 when `revision` is not the current one or the name is taken |
| `POST /org/car-parks/{car_park_id}/fullness` | `carpark.fullness.record` | 201, the car park with the new record; 409 when it is not in use or `revision` is not the current one; 30 a minute per account, over all car parks |
| `GET /public/{site_key}/car-parks` | none, 300 a minute per address, over all site keys | `name`, `place`, `space_count`, `level`, `recorded_at` of each public car park in use |

The `org` routes act for `X-Barrels-Organisation` and take an account session or a
Barrels Parking session. A car park of another organisation is 404.

A record keeps who made it for 90 days; after that only the level and the time stay.

A car park cannot be deleted: set `in_use` to false, so its records stay.
