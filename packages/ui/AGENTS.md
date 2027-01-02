# @barrelsgd/ui — agent context

Agent rules for working with the shared UI package. For the full component list, Button variants, and import examples, read `packages/ui/README.md`.

## Import pattern — no barrel export

Every component is imported from its own path. There is no `@barrelsgd/ui` barrel export.

```ts
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Card,
  CardHeader,
  CardContent,
} from "@barrelsgd/ui/components/ui/card";
import { cn } from "@barrelsgd/ui/lib/utils";
```

Never import from `@barrelsgd/ui` directly — only from `@barrelsgd/ui/components/ui/<name>` or `@barrelsgd/ui/lib/<name>`.

## Adding a component

1. Add `packages/ui/src/components/ui/<name>.tsx`
2. Named exports only — no default export
3. Use `cn` for className merging, `data-slot` attribute on the root element
4. No `forwardRef` — React 19 passes `ref` as a prop directly
5. No `"use client"` unless the component truly requires browser interactivity — most primitives are server-renderable
6. Import via the full path in consuming apps — no barrel updates needed

Shared components required by an authorized task may proceed after checking consumers under the root Blast-Radius Gate. Ask first for changes outside scope or new design tokens.

## When to use `@barrelsgd/ui` vs a local component

**Use `@barrelsgd/ui`** for general-purpose primitives: buttons, cards, inputs, dialogs, tables, badges, etc. If the component would make sense in any app, it belongs here.

**Keep it local** for app-specific UI: a weather product card, a forecast strip, a leave-request row. Local components can import and compose `@barrelsgd/ui` primitives.

If you find yourself re-implementing a button or input from scratch inside an app, stop and use `@barrelsgd/ui`.

Composed, presentational components that are not primitives (`AccountMenu`, `AccountButton`) live in `packages/ui/src/components/<name>.tsx`, imported from `@barrelsgd/ui/components/<name>`; primitives stay in `components/ui/`.

## App catalogue and launcher

`lib/app-status` maps app ids to the owner's status (`live` or `soon`) and nothing else (#2475); `lib/app-catalogue` holds the name, summary, category and address of those apps. An id that is not in the map is not listed, by every selector and by the launcher. Apps the owner chose not to list are simply absent: never add an id, name or summary for one (the repository is public and the launcher ships to the browser); the few `hidden` entries are existing launcher keys only. The barrels.gd store reads the catalogue; `lib/app-launcher` imports only the statuses, advertises a public app only when it is `live`, and owns the `staff` flag (staff tiles follow membership alone, whatever the store status).

`lib/ask-to-join` (`askToJoinUrl`) builds the one link for an account an app refuses; pass the app's registry key and the sign-in site's address, on the server.

`components/sign-in-not-finished` (`SignInNotFinished`) is the one page an app shows for `?sign_in=expired`. The host draws `main` and any skip link and passes its name, the retry link and one help line. Never start the sign-in again from it by itself: that loops. Its test runs in `apps/web/account/src/components/sign-in-not-finished.test.tsx`.

Every catalogue entry also carries `audiences` (a non-empty set of `personal`, `business`, `staff`) and `install` (`open` or `pwa`), and `publisher` is `barrels`. The registry key of an app that signs people in is `APP_AUTH_KEYS` in `lib/app-status` (the one place id and registry key are joined); the catalogue exposes it as `authKey` on each listed app. Catalogue ids are never renamed. The launcher is keyed by catalogue id and maps the account API's registry keys through `launcherKeyForAuthKey` (`appIdForAuthKey` in `lib/app-status`); a staff tool with no catalogue entry keeps its registry key. A staff-scope registry app gets only the `staff` audience, and the `staff` audience never sits on a self-service key. The store gives no personal or business button to a staff app (the store does not read audiences yet; ADR-0072 slice 5). `scripts/guardrails/app-waitlist-parity.test.mjs` fails on each of those mismatches and on an `authKey` that is not a registry key, a duplicate `authKey`, a self-service registry app with neither a catalogue entry nor a place in its unlisted set, a coming-soon app with no notify list, a live pwa with no web manifest, and a registry the parser reads incompletely.

## Shared header (ADR-0087, #3970)

`lib/staging-address` is the one rule for links from one Barrels site to another: a test copy (a Cloudflare Pages branch other than `main`, or an app on `staging.barrels.gd`) links to the staging copy of the other app (a client's own site included), never to the live one. Static sites apply it to the finished build, server apps with `sameEnvironment`. The homepage also treats a build with no branch name (a pull request preview, a local build) as a test copy. It has no imports, because build scripts load it in Node.

`components/shared-header` (`SharedHeader`) is the one account-style header: logo and wordmark, `apps` (the `AppLauncher`), then `account` (the avatar menu) or a Sign in link from `signInHref`. `brand` follows the naming rule in `lib/shared-header` (`headerBrandText`): `barrels` and `account` say "Barrels", an `app` shows its own name with "from Barrels", never "Barrels X". Static sites (barrels.gd) cannot render React, so `renderSharedHeaderHtml` in the same import-free file draws the signed-out header as HTML with a native `<details>` grid; keep the two in step. Tokens only. Component tests run in `apps/web/account/src/components/shared-header.test.tsx`.

## Search and AI discoverability

Every public site serves `robots.txt`, `sitemap.xml` and `llms.txt` (llmstxt.org; owner decision 28 Nov 2026: the company is AI-first, so AI crawlers are welcome everywhere). Build them with `lib/seo` (`robotsRules`, `absoluteUrl`, JSON-LD) and `lib/llms-txt` (`llmsText`, `llmsPlain`, `llmsTxtResponse`). Each app's `src/app/llms.txt/route.ts` lists the same pages as its sitemap, with titles and descriptions; business- or author-typed text goes through `llmsPlain`, and an answer built from a list that could not be read is sent with `complete = false` so no cache keeps it. A new public site ships all three.

## Privacy prompt

One prompt for the Next.js apps (#2703; the static barrels.gd site and the phone apps still have their own handling until their slices land): `components/consent-prompt` (`ConsentPrompt`, and `PrivacyChoicesButton` for the footer link that reopens it). The rules (cookie format, an Accept lapses after six months and a Decline does not, which hosts share a choice, browser signals) are pure functions in `lib/consent`; `lib/consent-store` reads and writes the browser. Anything that needs consent gates on `readConsent()` from `lib/consent-store`, never on its own storage. `analyticsAllowed()` in `lib/consent-store` is the one function apps read; `ConsentPrompt` takes `regionDefault` (from `defaultConsentForCountry` of the `CF-IPCountry` header: declined in `OPT_IN_COUNTRIES` (EEA, UK, Gibraltar, Crown dependencies), accepted elsewhere), one choice covers the purposes analytics, marketing and personalisation, and cookieless counting always runs (#3995). The copy is the issue's one line: do not add a second layer, a third button or unequal Accept and Decline. `lib/browser-cookie` is the only place that assigns `document.cookie`. Identity (#3999): `PostHogProvider` takes `userId` (the opaque Barrels user ID, a UUID; never email, name or phone); `identifyUser`/`resetIdentity` in `lib/analytics-runtime` identify only while `analyticsAllowed()`, anonymous events carry no person profile, sign-out and withdrawal reset. Component tests run in `apps/web/auth/src/test/consent-prompt.test.tsx` (this package has no browser test environment).

While open, the prompt reserves its measured height in the document's bottom scroll padding and respects any larger clearance.

## App feel stylesheet

`@barrelsgd/ui/styles/app-feel` holds brand-neutral, behaviour-only CSS that makes
the web apps feel like native apps without PWA features: no tap flash, no
double-tap zoom wait on controls, no label selection on long-press, dialogs that
do not scroll the page behind them, and no CSS motion for people who ask for
reduced motion. Every Tailwind web app imports it right after Tailwind
(`scripts/guardrails/app-feel.test.mjs` enforces this). Keep colours, spacing and
type out of it.

## Layout stylesheet

`@barrelsgd/ui/styles/layout` holds the brand-neutral layout mechanism: the phone screen sizes
(`2xs`, `xs`, `phone`), the page column (`ui-column`), the card (`ui-card`), the note (`ui-note`), the small capitals
(`ui-kicker`), the press answer (`ui-press`), the finger-sized area (`ui-tap`) and the two easings.
Rules for space, columns, screen sizes, Tailwind, shadcn and Base UI: `docs/design-system.md`,
"Layout (every app)" and the two sections after it. A row that goes
sideways is `components/swipe-row` (`SwipeRow`), which adds arrows for a mouse. A shared part asks
for its own room
(`@container`, `@md:`), never for the screen (`lg:`).

## Token rules

All apps receive the design system's foundation block when they import `@barrelsgd/ui`. Use tokens — not hardcoded values.

```ts
// Use token utilities
className = "text-gm-body bg-background border-border";

// Not hardcoded values
className = "text-[14px] bg-[#ffffff] border-[#e2e8f0]";
```

Run `pnpm design-system:audit` to find drift. For the full token reference — `--gm-*` properties, Tailwind aliases, semantic tokens, and font rules — see `docs/design-system.md`.

## Anti-patterns

| Anti-pattern                                                   | Fix                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------ |
| `import { Button } from "@barrelsgd/ui"`                       | `import { Button } from "@barrelsgd/ui/components/ui/button"`      |
| `forwardRef` on a new component                                | Pass `ref` as a prop directly (React 19)                           |
| Hardcoded hex/px values that exist in the token set            | Use `--gm-*` CSS variables or their Tailwind aliases               |
| `"use client"` on a primitive that has no browser dependencies | Remove it — default to server-renderable                           |
| Promoting an app-specific component without checking consumers | Verify reuse, scope and the root Blast-Radius Gate                 |
| A4/PDF sizing or `font-gm-document` in a shared primitive      | Keep document-lane typography in app-local document templates only |
