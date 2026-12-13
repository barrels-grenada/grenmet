# Passkeys for everyone: how to switch it on

**Status:** Active runbook (owner actions)  
**Owner:** Barrels Grenada engineering (operator: repository owner)  
**Last updated:** 2026-12-13

Decision: #3630 (c), issue #3756, ADR-0082 decision 10.

## What is already built

After an emailed-code or Google sign-in, an account with no passkey, on a browser
that can make one, sees "Sign in faster next time" with **Use Face ID or
fingerprint** and **Not now** (`apps/web/auth/src/lib/passkey-offer.ts`).

- **Once per browser, 90-day cooldown.** The offer marker cookie is set the moment
  the prompt is offered. "Not now", a cancelled device prompt and a finished
  registration all leave it set for 90 days. Nothing forces a passkey.
- **Never blocks sign-in.** A flag that is off, a failed lookup or an unsupported
  browser skips the prompt.
- **Recovery is unchanged.** A passkey is added to the account, never in place of
  the emailed code or recovery codes (ADR-0082 decision 5); staff keep the
  authenticator app and recovery codes (decision 6).

The only thing that limits the offer today is the pilot: `passkeys-pilot` names
staff and listed people.

## Switch it on (owner, after the phone checks pass)

Check first, on a real iPhone and a real Android phone, on staging:

1. Sign in with an emailed code on `auth.staging.barrels.gd`. The prompt appears.
2. "Not now" goes on to the app; signing in again on that browser does not ask again.
3. In a private tab, accept: the device asks for Face ID or the screen lock and the next sign-in
   offers the passkey. Recovery codes appear only for staff who are not
   superusers; ordinary accounts and the owner see none, which is correct.
4. Remove the passkey in the account site; the emailed code still signs in.

Then, in `admin.barrels.gd` > Flags:

1. `passkeys`: audience `everyone`, enabled, in the `staging` environment for the
   phone checks above and in `production` for the real switch (it opens the routes; it should already be on for the pilot).
2. `passkeys-pilot`: set the audience to `everyone` and enable it. This ends the
   pilot: every account is offered a passkey at its next code sign-in.

Switch it off again by disabling `passkeys-pilot` (back to the pilot; ordinary
accounts that already registered a passkey can no longer sign in with it and get a
generic error, the passkey still shows in their account, and the emailed code still works) or
`passkeys` (routes answer 404 and the prompt disappears). No deploy is needed;
flag changes take effect within the flag cache time.

`apps/api/fastapi/tests/auth/test_passkeys.py` proves both directions for the
`passkeys-pilot` switch. The flag is off by default: this change adds no flag
and turns nothing on.
