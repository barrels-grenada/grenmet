# Barrels Design System

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

`@barrelsgd/ui` owns the brand-neutral token contract and repo enforcement: `packages/ui/src/styles/globals.css` holds it, and `gms`, `gaa-admin`, `auth` and `docs` receive a generated copy (`pnpm design-system:sync`). The GMS `--gm-*` palette lives in `packages/gms/src/styles/foundation.css` (see [Brand packages](#brand-packages)).

> **Figma is not linked to this repository** (see [ADR-0012](./adr/0012-decouple-design-tooling-from-figma.md)). Design intent arrives as a Claude Design canvas, a screenshot, or a brief — see [Design Workflow](./design-workflow.md). Sections below that describe the old Figma file map and the Code Connect pilots are retained as **history**, not current process.

Compact, agent-readable lane specs in the [DESIGN.md format](https://github.com/google-labs-code/design.md) — tokens by role, type scale, shape, elevation, components, do/don't — live in `docs/design/`: [gms](./design/gms.md), [gaa-admin](./design/gaa-admin.md), [admin](./design/admin.md), [account](./design/account.md), [bookings](./design/bookings.md), [events](./design/events.md), [barrels](./design/barrels.md), [commit](./design/commit.md), [mbia](./design/mbia.md), [signal](./design/signal.md), [elections](./design/elections.md), [babydoll](./design/babydoll.md), and the phone apps [printix](./design/printix.md), [shopkeeper](./design/shopkeeper.md), [salesbus](./design/salesbus.md) and [janitor](./design/janitor.md). `scripts/docs/design-md.test.mjs` fails if their colours drift from the CSS.

This guide stays implementation-focused. The broader GMS service framing, catalogue, draft warning model, and roadmap live in [GMS Digital Service Architecture](./architecture.md).

---

## Confirmed v1 decisions

- Web UI typography is lane-split by design, not one family — ratified as final v1
  policy after a full app-by-app review:
  1. **GMS institutional** (`gms`, `docs`, `cap`, `gmsdash`; plus brand-neutral `admin`) — Noto Sans through
     `--brand-font-sans`, unmodified (screen and print share one family — see commit
     `7dcfc9ff`).
  2. **Internal staff tool** (`gaa-admin`) — Inter by default, user-switchable (Geist,
     Schibsted Grotesk, Noto Sans, Geist Mono, JetBrains Mono) via its font-switcher
     registry (`PREFERENCE_DEFAULTS.font = "inter"` in
     `packages/theme/src/lib/preferences-config.ts`). Personalization is a legitimate
     feature for a staff tool in a way it isn't for a public brand surface.
  2b. **`gaa-admin` document/print sub-lane** (wxproducts + hr, via the `Paper`
      component) — always Noto Sans through `font-document`, independent of the
      user's UI font choice, plus the monospace data role below for tabular/coded
      content such as `eregister.tsx`'s SYNOP/METAR displays.
  3. **`mbia`** (Grenada Airports Authority — a separate consumer brand from GMS) —
     Manrope (display) + Inter (body), via an explicit `--font-sans` override in its
     own `@theme inline` block.
  4. **`signal`** (a separate consumer/editorial brand) — Source Serif 4 (headlines) +
     Inter (body), same override pattern as `mbia`.
  4b. **`elections`** (Elections Grenada, a separate consumer brand) — Source Serif 4 +
      Inter like `signal`, with its own `--el-*` palette; see `docs/design/elections.md`.
  4d. **`auth`** (the shared sign-in at `auth.barrels.gd`, a Barrels platform screen) —
      the Barrels "Plain" skin and Manrope, like `barrels` and `account` (`--auth-*` in its
      `globals.css`, after the generated block); no Met Office palette or logo. The Met Office sites keep
      their own look.
  4c. **`events`** (Barrels Events, a Barrels consumer brand) — Bricolage Grotesque
      (display) + Inter (body); see `docs/design/events.md`.
  5. **Transactional email** (`packages/email-templates`) — hardcoded
     `Arial, Helvetica, sans-serif`. Intentional, not a gap: email clients don't
     reliably honor custom/web fonts, so a web-safe stack is the correct choice here.

  `cms` (pure Payload CMS admin — no custom font code; typography comes entirely from
  Payload's own bundled UI) and `packages/gms/src/styles/foundation.css` (deliberately
  typography-free — colors only, by the file's own design) are out of scope.

  **Phone apps:** an earlier exploration floated one shared "PWA lane" font treatment;
  it was not adopted. The phone apps under `apps/pwa` (Printix, Shop Keeper, Salesbus,
  Janitor) are built on `packages/pwa-kit` and each has its own lane spec in
  `docs/design/`.

  **Considered and declined:** a wholesale font swap for any lane (e.g. IBM Plex
  Sans) — nothing in a 12-typeface comparison bench justified the visible-rebrand
  cost; Atkinson Hyperlegible for warning banners — was tied to the now-retracted PWA
  framing, not worth a new font asset for a hypothetical (`packages/gms/src/components/alert-card.tsx`
  is the one component where this could be scoped if ever revisited); and any change
  to `packages/email-templates` — Arial/Helvetica stays.
- A monospace data role exists for tabular/coded content — raw METAR/TAF/SYNOP
  strings, station IDs, other fixed-width data — via `--brand-font-mono` and the
  `font-mono` Tailwind alias. It resolves to JetBrains Mono where an app loads it
  (`gaa-admin`, already loaded via its font-switcher registry) and falls through to
  the system monospace stack everywhere else, so no new font asset was needed to add
  it. `InfoTable` (`apps/web/gms/src/components/pages/info-table.tsx`) exposes a
  `monoColumns` prop for this; `gaa-admin`'s `eregister.tsx` already used bare
  `font-mono` throughout and now resolves through the deliberate token instead of the
  browser's generic system-mono stack.
- Official PDFs, bulletins, forms, and fixed-output documents use Noto Sans through `--brand-font-document` and `font-document`; the weather PDFs, except the Climate Bulletin, set their headings in Cabin. Forecast, bulletin and outlook PDFs are
  rendered by FastAPI (WeasyPrint, Noto Sans, `--gm-*` tokens mirrored in
  `src/wxproducts/forecast_pdf.py`); gaa-admin has no in-browser wxproducts print
  layouts left.
- Dark mode is supported via the class-based `dark` variant (see [Dark Mode](#dark-mode)) —
  V1's original light-only constraint has been superseded. `gaa-admin` and the public `gms`
  site (light by default, its own scoped GMS dark palette) wire a runtime toggle through
  `@barrelsgd/theme`; see Dark Mode below for the token architecture gap that remains.
- `gms` is the public web reference implementation.
- `gaa-admin` is a denser internal dashboard lane that uses the same foundations without copying public-site layout density.
- For v1, the user is the sole approver for public `--gm-*` token additions or value changes.

---

## Figma File Map (historical)

> Retained as a record of the v1 Figma bridge, which is no longer linked (see [ADR-0012](./adr/0012-decouple-design-tooling-from-figma.md)). Nothing here is a current instruction.

Former design source: [GrenMet v1](https://www.figma.com/design/kfVRAcgxzhs4Sj6aCRyOz4/GrenMet-v1?m=auto&t=86C75Bo0qLxDz03f-6).

As of 2026-06-13, the file has ten top-level pages. Query pages by node ID — the MCP page listing for this file is stale and returns only a subset.

| Page | Node ID | Role |
|---|---|---|
| `00 Overview` | `92:2` | File cover, file guide, changelog, and GMS Digital Service Architecture board. |
| `01 Process` | `61:615` | Working page: decision log, roadmap, open questions, collected and superseded references. |
| `10 Brand` | `167:13414` | Logo artwork and variants, logo usage rules, brand color source notes. |
| `11 Foundations` | `815:98` | Canonical v1 token reference: color, typography, spacing, radius, shadow, height, token registry, and `--gm-*` code contract. |
| `12 Design System` | `92:3` | Usage guidance: workflow, applying foundations, pattern guidance, accessibility/QA, handoff, governance, drift snapshot. |
| `13 Components` | `92:4` | Active component library, component rules, drift snapshot, production sections, deprecated components, and archive. |
| `14 Icon Library` | `785:72` | Meteocons, Lucide, and weather/astronomy icon sets (2,213 components). |
| `20 Products` | `274:21783` | Report production workflow: current report, review, final, export specs, handoff, archive. |
| `30 Website` | `275:21785` | Desktop and mobile homepage screens, built entirely from `13 Components` instances. |
| `99 Archive` | `92:7` | Superseded documentation (archived PDS handoff/code contract). Reference only. |

The Figma changelog records `v1.3` on 2026-06-13: Input `invalid` promoted to a component-set state, Button `size=touch` added, the `font-sans` variable added (81 variables), the repo bridge repaired (scripts, cap app, docs), and Process/Brand cleanup.

The `13 Components` page is the repo handoff map for v1:

| Section | Handoff role | Repo direction |
|---|---|---|
| `00 Guide / Component Rules` | Component operating rules and 2026-05-31 drift snapshot. | Keep this aligned with the audit summary below. |
| `01 Core UI` | Production core primitives. Figma documents `Button` (42 variants, including `size=touch`) and `Input` (3 states, including `invalid`) — 45 variants across 2 component sets. | `Button` has local Code Connect. `Input` exists in Figma and code; local Code Connect remains next. |
| `02 Weather Domain` | Alert cards, compact alert cards, forecast headline, metrics, metric grid, and IBF matrix. | Weather warning and IBF components should graduate through `@barrelsgd/ui` only after APIs are stable. |
| `03 Product PDF` | A4 report shell/body/header/footer, product badges, alert grid, alert section, and forecast details with IBF. | Keep fixed A4 dimensions and Noto Sans in the Document Templates lane. |
| `04 Website / Shared` | Shared public website components: logo, accent line, social button, footer link, author row, section header, warning rows/accordion, summary/news cards, and 44px icon buttons. | Public website patterns should be validated in `gms` before broad reuse. |
| `05 Website / Desktop` | Desktop site header, desktop navigation menu, forecast date rail, and forecast date tab. | Desktop navigation should stay public-weather-specific unless reused outside the website lane. |
| `06 Website / Mobile` | Mobile header, mobile navigation row, warning shortcut, subnav link, nav drawer, and mobile footer. | Mobile shell work should preserve the light-only v1 contract and `--gm-height-header`. |
| `07 Website / Composition Patterns` | Latest updates and weather news sections, including mobile compositions. | Promote only repeated composition patterns; keep content-specific layout local. |
| `08 Icon Usage / Link to Icon Library` | Link/reference point for icon usage. | Prefer existing icon libraries in code; avoid creating one-off SVG systems unless a product requires them. |
| `10 PDS / Weather Severity` | Guidance for severity ladder and severity token usage. | Keep severity tokens aliased to risk tokens and pair color with text labels. |
| `11 PDS / Accessibility` | Contrast, focus, warning, and light-mode guidance. | Keep warning contrast checks passing and avoid active dark-mode behavior in v1. |
| `12 Documentation Components` | Internal documentation components, including cover hero, guide card, status chip, metadata row, accent bar, and architecture board. | These are Figma documentation components, not default web app primitives. |
| `98 Deprecated / Legacy Website Components` | Deprecated legacy website components. | Do not map new code to deprecated Figma components. |
| `99 Archive / Pre-restructure Backup - 2026-05-31` | Pre-restructure checkpoint. | Reference only for recovery or comparison. |


---

## How the design system works

The architecture is recorded in
[ADR-0011](adr/0011-brand-neutral-design-tokens.md). Shared UI carries no brand;
brands are packages.

Three layers, all in `packages/ui/src/styles/globals.css`:

**1. Brand primitives (`--brand-*`, `--status-*`)**

The active brand's raw palette, plus a status palette held separately because
status meaning must survive a rebrand — a brand may change its blue, but not what
danger looks like. Role-named rather than colour-named, so a brand with different
hues can override them without the names going stale. These are
`@barrelsgd/ui`'s own defaults.

```css
--brand-primary: #15006b;
--brand-accent: #39a9f5;
--brand-surface-page: #ffffff;
--status-negative: #cc0033;
```

**2. Semantic contract**

`--background`, `--primary`, `--success`, `--warning` and the rest. Resolves only
through layer 1, never through a brand-specific palette, so overriding the
primitives rebrands every shared primitive without touching this layer. Shared
components reference this layer and nothing below it.

```css
--primary: var(--brand-primary);
--destructive: var(--status-negative);
```

**3. Tailwind v4 utilities (`@theme inline`)**

Exposes layer 2 as classes — `bg-primary`, `text-muted-foreground`,
`bg-success`. The shared type scale lives here too: `text-body`, `text-caption`,
`leading-heading-md`, `shadow-card`, `h-header`.

Spacing and radius are **not** in the token set. Their values duplicated
Tailwind's own scale exactly, so the utilities use it directly (`px-6`,
`rounded-lg`). Do not add `--spacing-<n>` tokens: Tailwind derives `p-4` from a
single `--spacing` multiplier, and a literal `--spacing-4` shadows the computed
scale and silently resizes every spacing utility in the repository.

### Brand packages

A brand owns its palette and assets in its own package. `@barrelsgd/gms` holds
the GMS logo, the `--gm-*` palette in `styles/foundation.css`, and GMS-specific
components. Only GMS surfaces import it:

```css
@import "@barrelsgd/gms/styles/foundation";
```

`gm` expands to *Grenada Met*, so the prefix is correct for a GMS package. The
dependency direction is one-way: `@barrelsgd/ui` must never reference `--gm-*`,
and a component needing a brand colour belongs in that brand's package.

### GMS palette (2026 identity)

The new logo and colours replace the old ones (owner, 23 Dec 2026). Values live in
`packages/gms/src/styles/foundation.css`.

| Token | Value | Role |
|---|---|---|
| `--gm-navy` | `#150578` | Primary dark surface, ink on light. 15.85:1 on white. |
| `--gm-blue` | `#2076ff` | Large areas and large white text only (4.1:1). |
| `--gm-blue-ink` | `#1565e6` | Links, buttons, small blue text. 5.2:1. |
| `--gm-sky` | `#33a1fd` | Fills and chart series. Navy text on top. |
| `--gm-sky-ink` | `#0b6bbd` | Small sky-hued text. 5.45:1. |
| `--gm-cloud` | `#a2d6f9` | Soft fills. |
| `--gm-pale` | `#f5fafe` | Quiet page bands. |
| `--gm-night` | `#0c0344` | Dark page. |
| `--gm-orange` | `#fe9920` | Logo and weather icons only. |

**Roles.** `--gm-accent` (cloud) is the highlight on navy and sky grounds and a
fill with navy text. `--gm-icon-sun` (orange) colours sun and sunrise icons.
`--gm-font-heading` (Cabin) is the heading face. A later theme swaps roles, not
brand colours.

**Orange is not an accent.** `#fe9920` and the amber warning `#ff9900` cannot be
told apart, so apps never use orange for buttons, links, banners or chips. Hazard
colours follow the CAP risk scale and do not follow the brand.

**The ink rule.** Text under 24px regular or 18.66px bold, and icons under about
24px, use an ink. Small **white** text sits on `bg-gm-blue-ink` or navy, never on
`bg-gm-blue`. `apps/web/gms/src/lib/theme-contrast.test.ts` checks every token
pair in light and dark.

**Input border.** `--gm-border` (`#cfe0f3`) is a decorative hairline. Controls
identified by their outline need 3:1 (WCAG 1.4.11), so the GMS brand layer maps
`--input` to `--gm-border-input` (`#85888d`).

**Emails and printed products** still carry the earlier colours and logo; they
change separately.

### How a GMS surface picks up the brand

Two lines in the app stylesheet, in this order:

1. `@import "@barrelsgd/gms/styles/foundation";` with the other imports — this
   supplies the `--gm-*` palette and the `gm-*` Tailwind utilities.
2. A **GMS brand layer** block *after* the generated design-system block, which
   remaps the layer 1 primitives onto `--gm-*`.

Apps that import `@barrelsgd/ui/styles/globals` directly instead of carrying
the generated block (`cap`, `gmsdash`) get step 2 from
`@import "@barrelsgd/gms/styles/brand";`, placed after the globals and
foundation imports. Keep it in step with the inline copies.

Every app that renders a shared component must also point Tailwind at that
package — `@source "../../node_modules/@barrelsgd/ui/src";` and, for the
Logo, `@source "../../node_modules/@barrelsgd/gms/src";`. Tailwind v4 scans
only the app's own source, so without it a utility used only inside the
package (the Logo's `dark:block`) is never generated. The auth sign-in panel
shipped an invisible logo this way; `scripts/guardrails/tailwind-sources.test.mjs`
now fails the build when an app imports a package's components without the
matching `@source`.

Step 2 is what actually rebrands shared shadcn primitives. Because layer 2
resolves entirely through layer 1, remapping ~19 primitives rebrands every
Button, Input, Card, Badge, Sidebar and chart without restating the semantic
contract. It cannot be an `@import`: CSS requires imports to precede other
rules, so the generated block would win. `gms`, `gaa-admin` and `docs`
carry it inline; `cap` and `gmsdash` import it. `auth` carries the generated
block but no GMS brand layer (it uses the Barrels platform look, above).

One correction lives in that block because layer 1 cannot express it:
`--accent` is the kit sky, a light hue, so it carries `--gm-text-primary`
(6.46:1) rather than the inverse text layer 2 defaults to (2.75:1).

Theme presets in `gaa-admin` use `:root[data-theme-preset="…"]` (specificity
0,2,0) and still win over the brand layer's `:root`, so preset selection is
unaffected.

### Logo

`@barrelsgd/gms/components/logo` renders the official GMS artwork in five
variants, from PNG files in `packages/gms/src/assets/logo`. No vector files exist
yet. That folder and the table in `components/logo.tsx` are the one place to swap
them. Never redraw, trace or recolour the artwork.

| Variant | Ratio | Light surface | Dark surface |
|---|---|---|---|
| `primary` | 4.19:1 | `primary-navy` | `primary-white` |
| `monogram` | 4.19:1 | as `primary` | as `primary` |
| `wordmark` | 2.73:1 | `wordmark-navy` | `wordmark-white` |
| `submark` | 1:1 | `submark-navyblue` | `submark-white` |
| `icon` | 1:1 | `icon` | `icon` |

`monogram` is the compact slot in headers and tight bars. It shows the full
lockup until the designer delivers a short "mark plus GMS" version. Keep the full
lockup at least 120px wide (`h-7` is 117px, so prefer `h-8` or more) and the
icon at least 24px.

The caller constrains the size (`className="h-9 w-auto"` for a lockup,
`className="size-7"` for the icon); never set `width`/`height` on it.

Favicons and home-screen icons are made from the icon file: `favicon.ico`
(16, 32, 48), `favicon-16x16`/`32x32` and a 180px `apple-icon.png` on white. A
simpler mark for 16px is wanted from the designer.

`docs` is a Barrels product: it keeps the earlier mark and colours, frozen in
`apps/web/docs` (`components/logo-marks.tsx`,
`styles/gms-before-2026-logo.css`), until the Barrels look is designed.
`auth` shows no GMS logo.

**Open item.** `--gm-shift-day` (`#a35c00`) still derives from the retired
orange. The duty-roster ramp needs a replacement tone that stays
distinguishable from morning and evening.

**Known pre-existing gap**, not introduced by the 2026 kit:
`--muted-foreground` on `--muted` is 4.11:1. It predates this palette (the same
two values were already paired) and is only a failure in that specific
combination — `--muted-foreground` on `--background` is 5.0:1.

### When to use what

| Use | How |
|---|---|
| Standard UI elements | Import from `@barrelsgd/ui/components/ui/<name>` |
| Colour | Semantic tokens — `bg-primary`, `text-muted-foreground`, `bg-success` |
| Spacing and radius | Tailwind's own scale — `px-6`, `gap-4`, `rounded-lg`; the steps are in [Layout](#layout-every-app) |
| Page column, card, note, small capitals, press answer | `ui-column`, `ui-card`, `ui-note`, `ui-kicker`, `ui-press` from `@barrelsgd/ui/styles/layout` |
| Type scale | `text-body`, `text-caption`, `text-heading-md` and their `leading-*` pairs |
| Official document typography | `font-document`; keep fixed document sizes inside document templates |
| GMS hazard colours | `--gm-risk-*` and `--gm-warning-*`, on GMS surfaces only |
| One-off measurements | Keep inline and treat as migration debt |

Avoid hardcoding values that exist in the token set. Run the audit to find drift:

```bash
pnpm design-system:audit
```

### Account menu (composed)

`AccountMenu` (`@barrelsgd/ui/components/account-menu`) is the corner control every Barrels app shows: a "Sign in" link when signed out, and when signed in a 44 px avatar button that opens the person's name and email, "Manage your Barrels account" (the account app), an optional "Your apps" list and "Sign out". It is presentational: the app reads its own session and env and passes the values and its own `/auth/logout` (or a Server Action) in. Colours come only from semantic tokens, so each lane's theme applies. Bookings is the first app to use it. A static site without a session passes `HeaderAccount` (`components/header-account`) instead: it asks the sign-in site for the first name and photo and then draws the same menu.

---

## Layout (every app)

The mechanism is the same everywhere; only colours, fonts, radius and shadow belong to a brand.
It lives in `packages/ui/src/styles/layout.css`. The public weather site uses it since December
2026; another app takes it by importing `@barrelsgd/ui/styles/layout` after Tailwind and setting its
own tokens.

**Space.** Tailwind's unit is 4px (`p-1`). Lay out in steps of 8px: 8, 16, 24, 32, 48
(`2 4 6 8 12`). 4, 12 and 20px (`1 3 5`) are half steps, for parts that belong together and
the inside of a card. 2px and 6px
(`0.5 1.5`) only inside a small part, such as an icon beside its label. 10px and 14px (`2.5 3.5`)
sit on no step: do not use them. Never `p-[13px]`.

**Columns.** Eight is a step of space, not a number of columns, and Tailwind sets no number of
columns. Use the smallest tool that does the job:

| Job | Tool |
|---|---|
| Things in a row that size themselves (buttons, chips, a label and its icon) | `flex` with `gap-*` |
| A set of equal cards | `grid` with the count per screen: 1 or 2 on a phone, 2 or 3 on a tablet, 3 or 4 on a desktop |
| A set whose number is not known | `grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]` |
| A row that goes sideways | `SwipeRow` (`@barrelsgd/ui/components/swipe-row`): finger and trackpad swipe, a mouse and the keyboard get arrows. Never a bare `overflow-x-auto` row |
| A page with a main part and a side part | `grid-cols-[minmax(0,1fr)_20rem]`; twelve columns (`grid-cols-12`) only when several rows must share edges |

Counts come from 1, 2, 3, 4 and 6, which all divide twelve, so the edges of different rows meet.
Use fixed columns where the reading order or a comparison matters (a forecast by day, a calendar);
let the row decide by itself (`auto-fill`) where the items could swap places. Choose the change of
columns from the smallest width at which the content still reads well, not from a device.

**Screen sizes.** Write the phone first, without a prefix; a prefix means "from this width and up".

| Name | From | Use |
|---|---|---|
| (none) | 0 | Phone |
| `2xs`, `xs`, `phone` | 304, 360, 390px | Only what a narrow phone needs: one column, a smaller logo |
| `sm` | 640px | Tablet starts |
| `md` | 768px | Two columns of text |
| `lg` | 1024px | Desktop starts: the menu bar opens |
| `xl` | 1280px | Wider edges |

Name sizes in `rem`, like Tailwind's own: mixed units sort in the wrong order. Never write a width
by hand (`min-[400px]:`); if a size comes back, name it here.

**Page or part.** The page asks for the screen (`lg:`). A shared part that can sit in a wide or a
narrow place asks for its own room: `@container` on the parent, `@md:` on the part. A part in
`packages/ui` never uses `lg:` for its own inside.

**Test sizes.** 280, 320, 360, 390, 412, 540, 640, 768, 820, 1024, 1280, 1440, 1920 and 2560px, plus
a phone on its side (844 by 390), light and dark. The page never scrolls sideways; 320px is the
width the accessibility rules ask for (a desktop page enlarged to 400%).

## Tailwind, shadcn and Base UI: our rules

Read on 23 December 2026 against the sources beside each rule.

**Tailwind v4**

- Repetition is solved by a component first. A named utility (`@utility`) is for one element used
  in many components, like `ui-card`. `@apply` is for styling a library we cannot give classes
  ([styling](https://tailwindcss.com/docs/styling-with-utility-classes),
  [custom styles](https://tailwindcss.com/docs/adding-custom-styles)).
- `@theme` holds a token that makes classes; `:root` holds a variable that does not. A token that
  points at another variable needs `@theme inline`. Shared tokens are a CSS file that each app
  imports ([theme](https://tailwindcss.com/docs/theme)).
- Whole class names only: `` `bg-${tone}` `` is never found. Map a prop to full names, as
  `SIGN_TONE` does. A shared package is scanned with `@source`
  ([sources](https://tailwindcss.com/docs/detecting-classes-in-source-files)).
- Never two classes for the same property on one element: the order in the stylesheet decides, not
  the order you wrote. Give the component a prop instead.
- Not any more: `bg-gradient-to-*` (`bg-linear-to-*`), `flex-shrink-*` (`shrink-*`), `bg-opacity-*`
  (`bg-black/50`), `bg-[--x]` (`bg-(--x)`), `!flex` (`flex!`), `theme()`, `tailwind.config.js`
  ([upgrade guide](https://tailwindcss.com/docs/upgrade-guide)).
- `gap-*` on a `flex` or `grid` parent for new work; `space-y-*` only for running text.
- `hover:` does nothing on a touch screen, so nothing may depend on it.

**shadcn** ([monorepo](https://ui.shadcn.com/docs/monorepo),
[theming](https://ui.shadcn.com/docs/theming))

- The code is ours: components live in `packages/ui/src/components/ui`, compositions of one app stay
  in the app. Look at a new version with `shadcn add <name> --diff` before taking it over.
- A brand changes token values, never the classes of a component.
- A link that looks like a button is a link with `buttonVariants()`, not a `Button` that renders a
  link: that would announce it as a button
  ([button](https://ui.shadcn.com/docs/components/button)).

**Base UI** ([styling](https://base-ui.com/react/handbook/styling),
[composition](https://base-ui.com/react/handbook/composition),
[animation](https://base-ui.com/react/handbook/animation))

- Base UI gives behaviour, keyboard and roles. Names, visible focus and contrast are ours.
- `render` swaps the element; a component passed to it takes the `ref` and spreads every prop.
- Style a state by its attribute (`data-open:`, `data-checked:`), not by a second piece of state.
- Popups open with a transition between `data-starting-style:` and `data-ending-style:` and grow
  from `origin-(--transform-origin)`, so they can be stopped halfway.

## Tokens, and working with AI agents

A **variable** is any named CSS value. A **token** is a variable that carries a decision ("the
ground of a card"), so changing it changes every place that made the same decision. Agents get
design right when they choose from named decisions and a check refuses the rest:

1. **Names by purpose**, not by look: `--card`, `--border`, `bg-primary`. A brand gives the values.
2. **One written guide per app** in the [DESIGN.md format](https://github.com/google-labs-code/design.md):
   tokens on top for machines, reasons below for people (`docs/design/<lane>.md`).
   `scripts/docs/design-md.test.mjs` fails when a colour there is not in the CSS.
3. **Parts with names**, found in one place (`packages/ui`), so nothing is drawn twice.
4. **Checks, not reminders.** A correction made twice becomes a test, like
   `apps/web/gms/src/lib/parts.test.ts`.
5. **Pictures.** A change of a page is looked at in the sizes above before it is called done.

CSS is the source. The [Design Tokens format](https://www.designtokens.org/tr/2025.10/) (JSON) is
for passing tokens to other tools; we add an export when a tool needs one, not before.

## Lanes

Keep the design system split clear while it grows:

- **Core UI** is the reusable primitive surface in `@barrelsgd/ui`: `Button`, `Input`, `Badge`, `Card`, `Dialog`, `Select`, `Table`, `Tabs`, `Tooltip`, and similar app-agnostic building blocks.
- **Public Weather/Product UI** is the public product layer: forecast cards, warning cards, current conditions, navigation, weather news, mobile menus, alert summaries, and product badges.
- **Document Templates** are fixed-output A4/PDF/bulletin layouts, official forecast templates, HR forms, and official reports. This lane may use Noto Sans and fixed dimensions that normal web components should not inherit.

Visual similarity is not enough to merge the lanes. A design component should map to the code component that owns its real API.

`GrenMet` now survives only as the name of the Figma artifacts; the repository side is brand-neutral after transition boundaries 3-5. Renaming those Figma files retires the term entirely.

## Token Flow

The v1 bridge is intentionally CSS-first:

1. `packages/ui/src/styles/globals.css` defines the repo-enforced `--gm-*` custom properties and shadcn-compatible semantic tokens.
2. Tailwind v4 `@theme` aliases expose design-system color, spacing, and radius utilities.
3. App stylesheets receive the generated `BARRELS DESIGN SYSTEM V1` block from `@barrelsgd/ui`.

Run the sync command after editing the canonical block:

```bash
pnpm design-system:sync
```

Run the check command before committing design-system work:

```bash
pnpm design-system:check
```

The check fails if an app has a stale generated block or declares `--gm-*` tokens outside the generated block. Apps may keep local compatibility variables during migration, but obvious values should map back to design-system tokens.

`gms` remains the first app mirror for the v1 design-system contract. All web apps now receive the same foundation block, while deeper component migration stays phased.

## Governance

Public `--gm-*` tokens are a contract across `@barrelsgd/ui` and the web apps. During v1, new public tokens and token value changes require user approval before they become part of the contract.

Approved token changes land in `packages/ui/src/styles/globals.css`. After editing the canonical block, run `pnpm design-system:sync` so generated app blocks stay aligned, then verify with `pnpm design-system:check`.

App-local aliases are acceptable during migration only when they resolve back to `--gm-*` or semantic tokens. Do not promote app-specific document, dashboard, or product values into public tokens until they are repeated across apps or approved as a shared pattern.

## Foundation Compliance

The next v1 milestone is foundation compliance, not component migration. Apps should converge first on shared colors, typography, spacing, radius, shadows, and light-mode behavior.

Noto Sans is the Barrels design-system default and flows through `--brand-font-sans`
(`gms`, `docs`, `cap`, `gmsdash`, `admin`; `auth` loads Manrope); `gaa-admin` overrides it to Inter by default via its
font-switcher registry (see Confirmed v1 decisions, above). Official bulletins, PDFs, and
fixed-output documents use Noto Sans through `--brand-font-document` and the
`font-document` Tailwind alias. (No `--gm-font-document` or `font-gm-document` token
exists; document typography is a shared `@barrelsgd/ui` concern, not a GMS brand token.)

End each `next/font` fallback array and CSS font stack with `sans-serif`, `serif`, or `monospace` to match the typeface.

Document-specific fixed sizes and official-output typography must stay inside the Document Templates lane. Shared `@barrelsgd/ui` primitives should remain token-clean and should not gain A4, PDF, bulletin, or HR form assumptions.

Apps may keep temporary compatibility aliases, but the aliases should resolve back to `--gm-*` tokens or shared semantic tokens. Product-specific visual choices should be treated as migration debt unless they still use the design-system foundation.

Use `gms` as the first cleanup app. It should become the reference for how a public GMS app uses shared foundations before the same rules are tightened across the other apps.

The v1 foundation now includes practical typography, spacing, radius, and shadow tokens for the `gms` pilot. Keep this layer intentionally small: add tokens when a value is repeated or shared across apps; keep one-off layout measurements local.

The v1 type scale as of the current expansion:

| Token | Size | Line height | Use |
|---|---|---|---|
| `text-micro` | 10px | 16px | Timestamps, fine labels |
| `text-label` | 11px | 16px | Tag labels, pill text |
| `text-caption` | 12px | 16px | Captions, metadata |
| `text-body-sm` | 13px | 20px | Secondary body text |
| `text-body` | 14px | 20px | Primary body text |
| `text-body-base` | 16px | 24px | Card titles, prominent links |
| `text-heading-sm` | 18px | 24px | Section headings |
| `text-nav` | 20px | 28px | Navigation sub-links |
| `text-heading-md` | 30px | 36px | Page titles, nav section labels |
| `text-heading-lg` | 34px | 36px | Large display numbers (date, stats) |

Accepted pilot exceptions: fixed media dimensions (`h-[83px]`, `h-[254px]`, `h-[200px]`), the active-state border compensation in `WeatherDateNav` (`px-[1.5px] py-[7.5px]`), the month label tight leading (`leading-[14px]`), and the responsive container pattern (`max-w-7xl px-4 sm:px-6 lg:px-8`).

### App Roles

The staff screens for HR, WxWatch, WxProducts and Stores (route `/salesbus`) are
modules of `gaa-admin` (the CAP screens moved to the CAP desk, #2277). Separate apps now exist beside them: `apps/web/cap` (the public
CAP alert hub and the CAP desk, ADR-0054), `apps/web/hr` (Barrels HR, scaffolded, not
deployed) and the phone apps in `apps/pwa` (`docs/design/<app>.md`). The table below
covers the web apps.

| App | Design-system role | Direction |
|---|---|---|
| `gms` | Public web reference app | Keep this as the lowest-drift public implementation and validate public patterns here first. |
| `gaa-admin` | Internal dashboard normalization target; hosts the cap/hr/wxwatch/wxproducts/salesbus modules | Preserve operational density while mapping TailAdmin aliases back to design-system tokens. Keep Noto Sans/A4 dimensions inside the wxproducts and hr document modules; the shell itself defaults to Inter. |
| `auth` | Barrels platform lane: the "Plain" skin and Manrope, as `barrels` and `account`; no GMS palette or logo | Align sign-in/sign-up surfaces with design-system radii, shadows, and semantic colors. |
| `docs` | Documentation-template cleanup lane | Keep content-template measurements local until the public shell is rebuilt. |
| `mbia` | Not yet on the generated foundation block; imports `@barrelsgd/ui/styles/globals` directly | Highest hard-coded-color count outside `gaa-admin`/`docs`; bring under the same audit/doc coverage as the other apps. |
| `signal` | Not yet on the generated foundation block; imports `@barrelsgd/ui/styles/globals` directly | Uses `Source_Serif_4` instead of the shared sans; carries app-local `--signal-*` tokens unmapped to the design system. |
| `events` | Not yet on the generated foundation block; imports `@barrelsgd/ui/styles/globals` directly | Lowest drift of the three direct-import apps as of this writing. |
| `account` | Barrels lane; same shared semantic tokens as `bookings` (no GMS palette), no new tokens | Lane spec in `docs/design/account.md`; a person's own Barrels account (ADR-0057). |
| `bookings` | Barrels lane; imports `@barrelsgd/ui/styles/globals` directly with shared semantic tokens only (no GMS palette) | Lane spec in `docs/design/bookings.md`; business name leads public pages. |
| `elections` | Imports `@barrelsgd/ui/styles/globals` directly with app-local `--el-*` tokens (party, referendum and map colours) | Colour is reserved for data; lane spec in `docs/design/elections.md`. |
| `cap` | GMS-branded public CAP alert hub; imports `@barrelsgd/ui/styles/globals` directly plus `@barrelsgd/gms/styles/brand` | Noto Sans via `next/font`; monogram header. |
| `gmsdash` | GMS Pro (a GMS client service); same pattern as `cap` | Noto Sans via `next/font`; monogram header; GMS brand layer since 2026-10-19. |
| `admin` | Barrels control plane; brand-neutral `@barrelsgd/ui` defaults only (`docs/design/admin.md`) | Noto Sans via `next/font`. |
| `cms` | Payload CMS admin; out of design-system scope | Payload's own admin UI is not migrated; do not extend `--gm-*`/foundation coverage here without a separate decision. |

**Foundation block coverage.** `gms`, `gaa-admin`, `auth`, and `docs` receive the generated
`BARRELS DESIGN SYSTEM V1` block (via `pnpm design-system:sync`) and are covered by the
blocking `design-system:check` gate. `mbia`, `signal`, and `events` import
`@barrelsgd/ui/styles/globals` directly instead and sit outside that gate — this is the
current state, not a settled decision; whether the two patterns converge is open.

### Migration Order

1. `gms`, because it is the public web reference.
2. `@barrelsgd/ui`, because shared primitives must stay token-clean.
3. `gaa-admin`, mapping TailAdmin aliases back to design-system tokens while preserving dashboard density.
4. `wxproducts` and `hr`, keeping Noto Sans and fixed A4 dimensions inside the document lane.
5. `auth`, `wxwatch`, `salesbus`, and `docs`, guided by audit output and app-specific risk.

### Migration Checklist

| App | Status | Accepted exceptions | Next action |
|---|---|---|---|
| `gms` | Reference app | Fixed media heights and `WeatherDateNav` active-state compensation | Keep as the visual baseline and avoid component rewrites until foundations settle. |
| `auth` | Brand cleanup | None for v1 unless approved in roadmap notes | Replace repeated radii and shadows with design-system tokens. |
| `docs` | Template cleanup | Docs-template layout measurements remain local until the shell is rebuilt | Highest migration debt of the four gated apps — see audit summary below. |
| `gaa-admin` | Dedicated template normalization; hosts cap/hr/wxwatch/wxproducts/salesbus as modules | TailAdmin scale compatibility may remain while mapped back to design-system tokens; A4/PDF dimensions and Noto Sans stay local to the wxproducts/hr modules | Map template aliases to design-system tokens; module-level exceptions (fixed A4 dimensions, gallery/lightbox viewport sizing, touch-target sizing) stay local to their module rather than becoming shell-wide. |
| `mbia` | Not on the generated block | — | Bring onto foundation coverage or confirm direct-import stays the pattern; see App Roles above. |
| `signal` | Not on the generated block | — | Same as `mbia`, plus resolve the `Source_Serif_4` / non-canonical font drift. |
| `events` | Not on the generated block | — | Same as `mbia`. |
| `elections` | Not on the generated block | Party/referendum/map colours are data colours, not brand | Keep `--el-*` app-local; colours drift-tested via `docs/design/elections.md`. |

Run the warning-only audit command to find foundation drift:

```bash
pnpm design-system:audit
```

For a complete uncapped report, run:

```bash
pnpm design-system:audit:full
```

The audit reports hard-coded colors, non-canonical font usage, arbitrary spacing and radius values, app-local shadows, active dark/system theme hooks, and local theme tokens that do not map back to the design system. It does not fail CI yet; use it to plan cleanup before promoting selected rules into blocking checks.

## Foundation Audit

The canonical **brand-neutral** token set lives in `packages/ui/src/styles/globals.css` (brand primitives, status semantics, shared type/shadow scale — no `--gm-*` tokens; those moved out in boundary 5b). The canonical **GMS palette** — 48 public `--gm-*` tokens covering brand hues, inks, surfaces, text, risk/warning pairs, and border/focus — lives in `packages/gms/src/styles/foundation.css`. There is no external collection to reconcile against.

Before changing a token value, run `pnpm design-system:audit` to see where it is already used, and `pnpm design-system:contrast` if the change touches a warning fg/bg pair.

_Historically this contract was mirrored in a Figma collection named `GrenMet Foundations`; that mirror is retired._

Repo-side audit status as of 2026-06-13 (the `design-system:*` scripts were broken from 2026-05-31 until 2026-06-13 by a `rootDir` path bug after they moved under `scripts/design-system/`; fixed, and `cap` added to sync and audit coverage):

- `pnpm design-system:check` passed then. Today the generated block is carried by `gms`, `gaa-admin`, `auth` and `docs` (see Foundation block coverage, above); run the check for the current state.
- `pnpm design-system:contrast` passes for all five warning foreground/background pairs.
- `pnpm design-system:audit` remains warning-only. It reports expected migration debt, not CI failures.

Current audit summary (2026-10-19, after the audit was widened to every
Tailwind app; `cms`, `barrels` and `babydoll` stay out of scope):

| App/package | Audit status |
|---|---|
| `admin`, `cap`, `gmsdash` | No findings. |
| `auth` | 2 findings: `next-themes` system-preference hooks instead of the `@barrelsgd/theme` store. |
| `gms` | Reference app with only accepted pilot exceptions: fixed media heights, `WeatherDateNav` active-state compensation, and month label leading. |
| `signal` | 24 findings: hard-coded colors (12), unmapped local `--signal-*` tokens (11), typography (1). Documented editorial lane. |
| `mbia` | 52 findings: hard-coded colors (18), unmapped local tokens (18), typography drift (13). Separate GAA consumer brand. |
| `events` | 38 findings: colors (18), local tokens (15), typography (3), spacing (2). Barrels Events brand. |
| `docs` | 46 findings: unmapped local tokens (29), spacing (11), typography (4), color (1). The template's emerald accent moved to GMS blue on 2026-10-19 (colors 13 → 1). |
| `gaa-admin` | 83 findings: typography (27), colors (25, mostly MapLibre/canvas and motion literals that cannot read CSS variables), spacing (23), local tokens (6). |
| `elections` | ~330 findings, nearly all the documented `--el-*` palette, 2px seat squares and editorial tracking (`docs/design/elections.md`). Treat as lane-local, not drift. |
| `@barrelsgd/ui` | 65 findings, almost entirely arbitrary spacing (39) and radius (16) in upstream shadcn primitives (`chart.tsx`, `sidebar.tsx`, `combobox.tsx`) that predate the token contract. |

The audit also surfaces two additional categories not present in the initial pilot:
- **darkMode** — now scoped to system-preference auto-detection (`prefers-color-scheme`, `enableSystem`, `defaultTheme="system"`, `resolvedTheme`, `setTheme("dark")`) that bypasses the `@barrelsgd/theme` preferences store. It no longer flags `dark:` utility classes or `.dark {}` rule blocks — those are the sanctioned dark-mode mechanism (see [Dark Mode](#dark-mode)) and were previously ~144 false positives across the repo (90 of them in `docs` alone). Zero live findings as of this pass.
- **typography** — detects font imports and `--font-sans` overrides that bypass the shared font bridge. Web UI typography should resolve back to `--brand-font-sans`; official document templates use `--brand-font-document`. (There is no `--gm-font-sans` or `--gm-font-document` token — typography is a shared `@barrelsgd/ui` concern, not a GMS brand token.)

Surface tokens `--gm-surface-secondary` (`#eaf2fb`) and `--gm-surface-muted` (`#e4eef7`) are now first-class design-system tokens. The shadcn semantics `--secondary`, `--muted`, and `--sidebar-accent` resolve through them rather than declaring raw hex. The fixed header dimension is exposed as `--gm-height-header: 72px` with a `h-gm-header` Tailwind alias, distinct from the spacing scale token `--gm-spacing-72`.

Warning token pairs are first-class v1 tokens. Use `--gm-warning-{green|yellow|amber|red|grey}-{bg|fg|border}` or the matching Tailwind aliases (`bg-gm-warning-red-bg`, `text-gm-warning-red-fg`, `border-gm-warning-red-border`) when rendering warning, impact, response, or status labels. Raw risk colors remain available as primitives, but foreground/background use must go through verified pairs unless contrast is checked explicitly.

Run the contrast guard after changing warning color tokens:

```bash
pnpm design-system:contrast
```

## Dark Mode

Dark mode is supported via the class-based `dark` variant. The foundation defines `.dark` token overrides (background, foreground, card, popover, primary, secondary, muted, accent, border, ring, chart-1..5, sidebar-*), so semantic tokens (`bg-background`, `text-foreground`, `border-border`) adapt automatically and most primitives need no `dark:*` branches.

Apps may follow the user's theme preference (light / dark / system) via the `@barrelsgd/theme` preferences store, which sets `data-theme-mode`/the `dark` class on `<html>` (with SSR cookie persistence + a boot script to avoid flash). Printable document "papers" intentionally stay light (white) in both modes — only the surrounding chrome adapts.

`gaa-admin` ships the shared `.dark` palette in its `globals.css`. The public `gms` site has its own GMS dark palette (`.gm-site.dark` in `packages/gms/src/styles/foundation.css`, approved 29 Sep 2026), scoped to that site so the other apps importing the foundation keep their own dark themes until they opt in. Prefer semantic tokens over parallel `dark:*` utility branches. When a token's dark value needs tuning, edit the `.dark` block alongside the light `:root` block, and keep warning-pattern contrast passing in both modes.

**Known architecture gap.** `packages/ui/src/styles/globals.css`'s `.dark {}` block
currently hardcodes semantic-layer values directly (e.g. `--primary: #39a9f5`) instead of
resolving through layer 1 brand primitives the way the light `:root` block does. Because
`.dark {}` sits outside `@layer base` while every brand layer (including GMS's) sits
inside it, the unlayered `.dark` rule wins by CSS layer precedence regardless of source
order — so activating `.dark` on a GMS surface other than the public site replaces the
GMS palette with `@barrelsgd/ui`'s own default dark colors. `gaa-admin` is not
GMS-branded in dark mode for that reason. The public `gms` site avoids it with its scoped
`.gm-site.dark` palette; routing `.dark` through layer 1 remains the fix for the other
GMS-branded apps, and new `--gm-*` tokens need approval per Governance, above.

## Warning Pattern Checklist

Use this checklist for public warnings, official bulletins, and impact-based forecast summaries. It reflects WMO impact-based/CAP principles and Met Office-style impact + likelihood guidance without claiming GMS uses the UK warning system.

- Headline
- Hazard
- Warning or response level text
- Impact
- Likelihood
- Validity, including issue time and expiry where applicable
- Source or issuing office
- What to expect
- What to do
- Next update

Warning color must always be paired with visible text. A yellow, amber, red, green, or grey marker is supporting information only; the level label, hazard, status, and action language must remain visible without color.

## Code Connect pilots (historical)

> Retained as a record. The Code Connect mapping (`packages/ui/src/components/ui/button.figma.tsx`) and the `@figma/code-connect` dependency were removed under [ADR-0012](./adr/0012-decouple-design-tooling-from-figma.md).

A single pilot mapped the shared React `Button` to a Figma component set covering the full React API (6 variants × 7 sizes = 42 variants; `size=touch`, min-height 48px, added 2026-06-13 for touch-target products such as `salesbus`). `Input` was documented in Figma with `default` / `disabled` / `invalid` states but never received a mapping.

Publishing never happened: the active Education account reached Figma upload and was rejected because Code Connect write access is not exposed for that account tier. That blocker, plus unlinking Figma, is why the pilot was retired rather than finished.

The React API those pilots documented is unchanged — `Button` still ships 6 variants × 7 sizes, and `Input` still uses a native `disabled` prop and `aria-invalid`.

## Deferred

The v1 bridge does not yet include dark-mode token modes, a separate generated token source package, a broader reusable typography and effect-style system, full component-level cross-app migration, or runtime schema reconciliation for the larger GMS service and warning strategy.
