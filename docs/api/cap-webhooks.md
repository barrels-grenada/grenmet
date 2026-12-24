# CAP webhook deliveries: guide for receivers

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

Audience: partners that receive CAP alert webhooks (#3396, #3245).

Each delivery is a `POST` with a JSON body, a 10 second timeout, and no redirects followed.

## Headers

| Header | Sent | Meaning |
| --- | --- | --- |
| `Content-Type` | always | `application/json` |
| `X-Cap-Signature` | when the hook has a secret | `sha256=<hex>`: HMAC-SHA256 of the raw body. Unchanged: existing receivers keep working. |
| `X-Cap-Event-Id` | always | Identifies one delivery (one alert job to one hook). It is the same on every retry of that delivery. Use it to drop duplicates; V2 covers it. |
| `X-Cap-Timestamp` | always | Unix seconds when this attempt was sent. It changes on each retry. |
| `X-Cap-Signature-V2` | when the hook has a secret | `t=<unix>,v1=<hex>`: HMAC-SHA256 of `<t>.<event id>.<raw body>` with the same secret, so the timestamp and event id are covered by the signature. |

The new headers are additive. You do not need to change anything today.

## Body

The JSON body names the alert and its published XML: `alert_id`, `snapshot_id`,
`signed` and `signing_failed` (both booleans, ADR-0089, #914). `signed` is true
when the CAP XML at `/api/cap/{identifier}.xml` carries a verified XML signature.
`signing_failed` is true when GMS has signing switched on but it failed, so an
emergency warning or a cancellation went out unsigned rather than not at all.
Trust these two only from a body whose V2 signature you have checked, or from the
public JSON view on the GMS origin (`/api/cap/alerts/{identifier}`, same fields).
The XML itself never says whether signing failed: a copy could forge that.
Signing is off today, so `signed` is false.

## A message you may never receive

When GMS cancels or replaces a warning while its delivery to you is still waiting for a
retry, that delivery is not sent any more. You get the cancellation or the update as a
delivery of its own. So a cancellation or an update can be the first you hear of a
warning: handle it without waiting for the message that it refers to.

## Planned change (not yet in effect)

After the CAP desk cutover (#918) and at least 30 days of notice from Barrels, V1 (`X-Cap-Signature`) will be removed on a set date. The date will be announced to partners. Until then V1 keeps working unchanged.

Barrels does not reject replays for you: the receiver does. Until you check `t` and the event id, a captured request can be replayed. V1 has no timestamp binding at all, so move to V2.

## Receiver replay window

- Accept a delivery only if `abs(now - t) <= 300` seconds (five minutes). Keep your clock in sync (NTP).
- Remember every `X-Cap-Event-Id` you have processed for at least 10 minutes (the window plus margin; longer is fine) and ignore a repeat. A retry of the same delivery has the same event id and a new `t`, so a repeated id is a duplicate, not a new alert.
- Reject a missing or malformed `X-Cap-Signature-V2`, or an `X-Cap-Event-Id` that does not match the one you verified.

## Secret rotation

A CAP admin (`cap.webhooks.manage`) rotates a hook's secret with `POST /api/v1/cap/webhooks/{id}/rotate-secret` (optional `overlap_hours`, default 72, 0 to 720; `0` cuts the old secret off at once, for a leaked secret). The new secret is shown once. For the overlap, two secrets are active:

- `X-Cap-Signature-V2` carries one `v1=` per secret: `t=<unix>,v1=<new>,v1=<previous>`. Accept the delivery if **any** `v1=` matches your secret.
- `X-Cap-Signature` (V1) stays signed with the **previous** secret, so receivers that have not changed anything keep working until V1 is removed.
- After the overlap ends, only the new secret signs and V2 has a single `v1=`.

Steps: rotate, store the new secret next to the old one, accept either, then drop the old one. A second rotation during an overlap drops the original (oldest) secret at once: only the secret before that rotation and the newest one are active, so a receiver that still holds only the original secret stops verifying.

## Verifying V2

1. Read `t` and `v1` from `X-Cap-Signature-V2`.
2. Compute HMAC-SHA256 over `"<t>.<event id>." + raw body` (the event id from `X-Cap-Event-Id`) with your secret and compare with each `v1` (during a rotation there are two) in constant time.
3. Check `abs(now - t) <= 300` seconds.
4. Skip the event if you have already processed its `X-Cap-Event-Id`.
