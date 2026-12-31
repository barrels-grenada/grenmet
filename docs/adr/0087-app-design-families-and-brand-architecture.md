# ADR-0087: App design families and brand architecture

## Status

Accepted 14 December 2026 (owner decision). Records the house-of-brands
direction of 7 December 2026 as an architecture rule and adds the design
families. Amends the motion rule in [`docs/design/barrels.md`](../design/barrels.md).
Related: [ADR-0011](0011-brand-neutral-design-tokens.md) (brand-neutral tokens),
[ADR-0068](0068-shared-admin-kit.md) (one admin shell),
[ADR-0072](0072-barrels-id-and-app-store.md) (account avatar and
app grid), [ADR-0086](0086-one-front-door-sign-in.md) (one sign-in front door).

## Context

Each app grew its own header and look. The Barrels lockup is drawn twice (the
account app and barrels.gd), several apps keep a local site header, and only
Bookings Studio uses the shared admin shell. Apps also named themselves
"Barrels X" in some places and not in others. The barrels.gd lane spec allowed
no animation, while the owner wants consumer surfaces that feel playful, like
shop.app.

## Evidence

- Lane specs in `docs/design/*.md`; shared pieces in `packages/ui`
  (`AppLauncher`, `AccountButton`, `AccountMenu`, `app-catalogue.ts`),
  `packages/admin-kit` and `packages/pwa-kit`.
- Theme rule (#2506, 3 December 2026): follow the device.
- House of brands (7 December 2026): products carry their own names.

## Options considered

1. One Barrels look for every app. Simple, but erases client brands and makes
   every product read as "Barrels X".
2. Every app its own look. Today's drift: duplicated headers, no shared account
   entry, inconsistent sign-in.
3. **A small set of design families, with a house-of-brands naming rule.**
   Chosen.

## Decision

1. **Brands like Meta (house of brands).** Each app's header shows its own name
   with a small "from Barrels" line. Only barrels.gd (wordmark "Barrels") and
   the Barrels account and admin console say "Barrels" as their name.
2. **Four design families.** Every app belongs to one:
   - **Ecosystem shell:** the account-style header (logo, wordmark, app grid,
     avatar). Used by the Barrels account, barrels.gd's top bar and the shared
     header of the apps.
   - **Shop-style consumer:** playful and colourful, like shop.app. Motion is
     user-driven: it answers a tap, swipe, scroll or hover; **nothing moves on
     its own** (no auto-advancing carousels or looping animation), and
     `prefers-reduced-motion` is respected. (Owner decision,
     30 Dec 2026: the homepage backdrop may play once on load, within five
     seconds, and never loops.) Used by the barrels.gd homepage
     body, Bookings public pages, the Events buyer pages and Rewards.
   - **Pro dashboard:** the admin-kit shell, like the GMS admin. Used by the
     admin console, Bookings Studio, HR and the other staff tools.
   - **Client brand:** the client's own look with a "Powered by Barrels" line
     (for example Babydoll Beauty Bar and the GMS sites).
3. **Light and dark in every app, following the device.** Light is the default
   look. A client-brand or tool app that has chosen a single scheme in its lane
   spec keeps it until its lane spec is changed.
4. Each lane spec names its family. A new app picks a family before its first
   screen is built.
5. **Scan is a tool, not a catalogue app** (owner decision, 15 Dec 2026,
   [ADR-0076](0076-barrels-events-scanner-replaces-printix.md) amendment 2): host
   apps open it for a job, so it is never advertised in the launcher grid, the
   store or a category, and has no "Barrels X" listing name.

## Consequences

- Easier: one shared header to build once and reuse; a clear rule for app names;
  consumer pages may now use user-driven motion.
- Harder: existing local headers and admin shells must move to the shared ones
  over time; each motion addition needs a reduced-motion path.
- Forbidden: "Barrels X" as a product name outside barrels.gd, the account and
  admin; motion that starts without user input.
- Follow-up: the shared account-style header on the account app and the
  barrels.gd top bar is the first story (Sprint 3).
