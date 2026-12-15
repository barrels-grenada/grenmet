# CAP webhook deliveries: guide for receivers

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-15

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

## Planned change (not yet in effect)

After the CAP desk cutover (#918) and at least 30 days of notice from Barrels, V1 (`X-Cap-Signature`) will be removed on a set date, and we expect receivers to verify `X-Cap-Signature-V2`, reject timestamps more than 5 minutes old and ignore repeated event ids. Secret rotation with two overlapping secrets will arrive in the same change. None of this is enforced yet: the date will be announced to partners.

Until strict replay rejection ships after the CAP desk cutover, a captured request can be replayed indefinitely unless the receiver checks `t` and the event id, and nothing on our side stops it. V1 has no timestamp binding at all.

## Verifying V2

1. Read `t` and `v1` from `X-Cap-Signature-V2`.
2. Compute HMAC-SHA256 over `"<t>.<event id>." + raw body` (the event id from `X-Cap-Event-Id`) with your secret and compare with `v1` in constant time.
3. Check `abs(now - t) <= 300` seconds.
4. Skip the event if you have already processed its `X-Cap-Event-Id`.
