# ADR-0089: CAP XML signing: what is built, what is missing, next slice

**Owner:** Barrels Grenada engineering (GMS owns the certificate and the warning policy)
**Last updated:** 2026-12-17

## Status

Proposed 17 Dec 2026 (#914). Nothing here changes code. Related:
[ADR-0007](0007-cap-warning-lifecycle.md), [ADR-0023](0023-cap-approval-before-publish.md),
[ADR-0056](0056-reuse-from-wmo-raf-open-source.md),
`apps/api/fastapi/src/cap/AGENTS.md`, `docs/api/cap-webhooks.md`.

History on #914: the owner decided on 8 Nov 2026 that published CAP XML should be
signed, needing a GMS-held certificate and a key plan. On 16 Dec 2026 the owner
deferred it; webhook V2 signatures (#4069, #3396) cover delivery integrity for
now. This note is the plan to pick up when GMS has a certificate.

## Context: current state on `origin/dev` (checked 17 Dec 2026)

- `src/cap/sign.py` already signs with XMLDSig through `signxml` (already a
  dependency, with `lxml`; no new package is needed for server-side signing).
  `sign_xml` makes an enveloped signature (`signxml` defaults: exclusive
  canonicalisation, RSA with SHA-256) and embeds the certificate. `verify_xml`
  checks against the configured certificate.
- It is off. Signing needs both `CAP_SIGNING_CERT` and `CAP_SIGNING_KEY` (PEM text
  or a file path; `src/cap/config.py`). With either missing, `sign_xml` returns the
  XML unchanged. No deployed environment sets them.
- `service._snapshot_from_xml` signs at publish and for cancellations, after the
  CAP 1.2 schema gate (`gate_cap_xml`). The signed text is stored in
  `CapSnapshot.xml`, hashed (`content_hash`), with `signed_at` and
  `signing_key_ref` (the label `CAP_SIGNING_KEY_REF`, default `cap-signing-key`).
  The public `/api/cap/{identifier}.xml` route returns that stored text, so a
  signed alert is served byte for byte as signed. The feeds (`rss.xml`, Atom) are
  not signed.
- `CapSettings.signing_certificate_ref` is a free-text field; its audit value is
  masked. It is not read by `sign.py`: signing config comes from environment
  settings only, so the field is a label today (PR #4271 touches its read key
  only, not this).
- Tests: `tests/cap/test_sign.py` covers the no-op and a sign/verify round trip
  with a self-signed certificate.
- The official schema (`standards/CAP-v1.2.xsd`, line 212) allows an
  `xmldsig#` element in `alert` (`any`, lax), so a signed document still passes the
  schema. No test proves that end to end through publish.

Gaps found:

1. No test publishes a signed alert through `_publish` and runs the XSD gate on
   the signed text, or checks that the public route serves a valid signature.
2. Signing failure is not handled: a bad key makes `sign_xml` raise inside
   publish. Emergency publish and cancellation must never be blocked
   (`cap/AGENTS.md`), so for those two only a signing error needs a fall-back to
   unsigned XML with an audit event and a duty-supervisor notice, like
   `schema_mismatch`. A normal publish stops instead.
3. No certificate validity check. `signxml` signing does not check the
   certificate's validity dates, so an expired or not-yet-valid certificate signs
   without error and the result is only caught by a receiver. Nothing alerts
   before a certificate lapses either.
4. The key is read from an environment variable as PEM text. That is the weakest
   custody option for the one secret that proves GMS authorship.
5. Nothing tells a receiver where to get the certificate or how to verify.

## What receivers expect (to confirm with each party)

CAP 1.2 (OASIS) lets an alert carry an enveloped XMLDSig `Signature` as its last
child and says receivers may verify it; signing is optional, and the standard
leaves trust (which certificates to accept) to the parties. I could not verify the
current published rules of the following from this repository, so each is a
question for GMS to put to the party, not a fact:

- **WMO Register of Alerting Authorities:** registration records the authority,
  its feed URL and contact; as far as known it does not require signed XML.
  Signing is supported by the WMO CAP profile and the cap-composer lineage ADR-0056
  ported from.
- **Google Public Alerts:** consumes CAP over HTTPS from a feed it has onboarded.
  As far as known it does not require a signature; it trusts the onboarded
  HTTPS source. A signature gives it nothing extra unless it asks for one.
- **Other aggregators and partners:** may verify. A signature only helps when the
  receiver holds, or can fetch, the GMS certificate or its CA chain.

So signing is a defence against an altered copy (a mirror, a cache, a man in the
middle on a non-HTTPS hop) and a proof of origin for partners that ask. It is not
a gate to being listed, which is why the 16 Dec deferral is reasonable.

## Options

1. **No signing.** HTTPS plus the existing last-known-good copy and V2 webhook
   signatures. Cost: none. Gives no proof of origin once a copy leaves our host.
2. **Server-side XMLDSig, key in a secret store** (what `sign.py` does). No new
   dependency. The key lives where the API worker can read it. Risk: anyone who
   gets the API host's secrets can sign false warnings. Mitigation is custody
   (below).
3. **External signer** (a signing service or HSM/KMS that holds the key and
   signs a digest we send: a cloud KMS, or an HSM at GMS). The key never reaches
   the API host. Needs a signing hook in `sign.py` (signxml supports a custom
   signing backend only with extra code), an account on the signer, and possibly
   money and a new SDK: **an owner decision**.

## Key custody and rotation

- **Certificate source:** a certificate issued to GMS (organisation name in the
  subject) by a CA GMS chooses, or a GMS-run internal CA. Self-signed works
  technically, but receivers must pin it by hand. Which CA is a GMS decision; GMS supplies the certificate.
- **Where the key lives (option 2):** never in the repository, an image or
  `.env.local` on a laptop. Staging and production secrets are rendered from
  GitHub Environments by `scripts/production/render-env.py`; the key goes there as
  a deployment secret (PEM text, preferred over a file path), separate keys for
  staging and production, and staging signs with a staging-only certificate so a
  staging leak cannot forge production. Only the API and worker processes
  that publish need it. `cap_config = CapConfig()` is built once at import, so a changed
  PEM-text secret needs the api and worker containers recreated; only a file
  path whose file is replaced in place is re-read (`_load`, on every signing
  call). `sign.py` never logs the key. Setting or changing the secret is
  owner action.
- **Who can change it:** only the owner, never through the CAP desk;
  `signing_certificate_ref` stays a label.
- **Rotation:** plan 12 months or the CA's lifetime. Steps: issue the new
  certificate, publish its public part on a stable GMS URL beside the old one,
  switch `CAP_SIGNING_CERT`/`CAP_SIGNING_KEY` at a quiet time and restart or recreate the api and worker, change
  `CAP_SIGNING_KEY_REF` (so each snapshot records which key signed it), keep the
  old certificate published until the longest-lived alert signed with it has
  expired. Old snapshots keep their old signature and stay valid against the old
  certificate; we never re-sign history.
- **Compromise:** switch the key at once and restart or recreate the api and
  worker so the new key is live, record an audit entry, and only then tell every
  verifying party (partners, aggregators, the WMO register contact) directly
  that the old certificate is revoked and from when; a leaked key can sign false
  warnings, so this is a security incident (`docs/security.md`). Receivers must
  never trust the staging certificate; the receiver note says so and lists only
  the production certificate.

## Downgrade rule for receivers

Once signing is on in production, the receiver note states that every alert
after a set date is signed, and that an unsigned alert counts only if it was
fetched from the GMS HTTPS origin. An unsigned copy from anywhere else is
rejected. The fall-back (emergency publish and cancellation only) is signalled
through channels an attacker cannot forge: `signed: false` and `signing_failed`
in the HMAC-signed V2 webhook payload and in the public JSON view served by the
origin. Never an in-XML marker, which a forger could copy.

## Decision proposed

Keep option 2 as the target and do not add option 3 unless GMS or a partner
requires keys outside the host. Do not enable signing in production until GMS
supplies a certificate and the slice below is built. Staging may sign earlier with
a throwaway self-signed certificate to prove the path.

## Recommended next slice (when GMS has a certificate; no new dependency)

1. Test: publish with a self-signed key through `_publish`, assert the stored XML
   passes `gate_cap_xml` and `verify_xml`, and `/api/cap/{id}.xml` serves it
   unchanged.
2. Failure path: in `_snapshot_from_xml`, verify the signature right after
   signing and treat a failed verification, or a certificate outside its
   validity dates, as a signing failure. On failure a normal publish stops with
   a clear 5xx class error and a duty notice; only emergency publish and
   cancellation publish unsigned, write a `signing_failed` audit entry, set
   `signed: false` as described in the downgrade rule and notify the duty
   supervisor.
3. Expiry: a daily worker check that logs an error and notifies when the
   certificate is within 30 days of expiry; show `signing_enabled`, key ref and
   expiry on the integrations view (no key material).
4. A short receiver note in `docs/api/` giving the certificate URL and how to verify.
5. Staging run with a throwaway certificate, then production after GMS supplies one.

## Owner decisions needed

1. Ask GMS for the signing certificate and which CA issues it (the blocker on
   #914).
2. Confirm option 2 (key as a deployment secret) or choose option 3 (new signer
   account, possibly cost and a new dependency).
3. Whether a partner (Google, the WMO register or another) actually asks for
   signed XML; until one does, signing stays deferred.
