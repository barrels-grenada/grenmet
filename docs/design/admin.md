---
version: alpha
name: Barrels admin
description: Quiet, dense staff console for the Barrels control plane. Shared @barrelsgd/ui tokens only; no local palette.
colors:
  primary: "#15006b"
  primary-accent: "#2478f2"
  background: "#ffffff"
  surface: "#f3f8fc"
  foreground: "#111827"
  muted-foreground: "#6b7280"
  border: "#d0d5dd"
  success: "#00843d"
  destructive: "#cc0033"
---

# Barrels admin

The control plane at `apps/web/admin`. It is an internal console, not a marketing
surface, and it is not GMS Admin: it must never borrow `gaa-admin`
modules, GMS tokens or client branding.

- **Tokens:** only the foundation block from `@barrelsgd/ui/styles/globals`
  (shadcn semantics such as `bg-background`, `text-muted-foreground`, `border`).
  The app defines no colours of its own, so dark mode and any future preset
  re-skin it for free. Name new tokens in the PR body.
- **Layout:** the GMS portal shell (`apps/web/gaa-admin`), rebuilt from shared
  primitives only: a collapsible inset sidebar (`@barrelsgd/ui` sidebar) with
  the product name, grouped navigation (Platform, Billing, Settings; lucide
  icons; the current page marked `aria-current`) and the signed-in user with
  Sign out in the footer; a slim top bar with the sidebar toggle; content in a
  padded full-width area. Navigation lives in `src/components/console-nav.ts`.
  Page titles use `PageHeader`; Overview shows status tiles (icon chip, large
  value, written status) and shortcut cards. Dense tables, usable at phone
  width (the sidebar becomes a sheet).
- **Status:** every status is written out (OK, Problem, Unknown) next to a
  badge; colour is never the only signal. A status the API cannot report is
  `Unknown`, never a made-up green.
- **Placeholders:** work that is not built is a dashed-border note saying it
  arrives in a later slice. No fake rows, no disabled controls that look live.
- **Actions:** destructive or recorded actions (verify, unverify, suspend) sit
  behind a disclosure with the reason field or an explicit confirm button, and
  say what they change. Results come back as a written notice, never colour alone.
- **Refusal:** signed-in non-superusers see a plain "Barrels staff only" page
  with no navigation and a sign-out button.
- **Motion and analytics:** none. PostHog stays off; Sentry captures errors
  only, with the shared privacy scrubbing.

Source: `apps/web/admin/src/`. Components come from
`@barrelsgd/ui/components/ui/<name>` (badge, button, card, table, skip-link).
