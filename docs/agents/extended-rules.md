# Extended agent rules

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22

Detail moved out of the root `AGENTS.md` to keep it short. The rules are
unchanged; `AGENTS.md` links here. Read the relevant section before touching
design tokens, branding, telemetry, monitoring or CI workflows.

## Design details

- Loop, and why Figma is not used: `docs/design-workflow.md`. Token contract: `docs/design-system.md`. Before building UI, read the app's lane spec `docs/design/<lane>.md` where it has one (`ls docs/design`; DESIGN.md format; drift-tested by `pnpm test:docs`).
- Style only with `--gm-*` tokens / Tailwind aliases / shadcn semantics — never hardcode color/spacing/radius or add design values to Tailwind config. The owner delegated design: an agent may add or change a `--gm-*` token when the design-system rules (`docs/design-system.md`) call for one, and names each token in the PR body. Tokens land in `packages/gms/src/styles/foundation.css`, **not** `packages/ui`. Run `pnpm design-system:sync` after editing the canonical block in `packages/ui/src/styles/globals.css`.
- Brand: navy `#0b132b`, blue `#2878f5`, sky `#37a3ef`, lime `#b9ee63`. Kit hues fail AA as small text — use `--gm-*-ink` for text under 24px regular / 18.66px bold, icons under ~24px, and fills behind small white text.
- Logo: `@barrelsgd/gms/components/logo`; never hardcode a path or set `width`/`height` (use `className`). Retired: `--gm-sun`, the orange wordmark.
- Token commands: `pnpm design-system:check` (gate), `:audit` / `:audit:full`, `:contrast`, `:sync`. Dark mode is class-based; prefer semantic tokens over `dark:*` in shared primitives; printable "papers" stay light.

### Reviewing or polishing UI: check these before reporting a gap

A review that reads one component file misses rules set elsewhere. Look here
first, and cite the file you checked:

- **Touch and motion base:** `packages/ui/src/styles/app-feel.css`, imported by every app's global stylesheet except `babydoll`, `barrels` and `cms`. It already sets `-webkit-tap-highlight-color: transparent`, `touch-action: manipulation` on controls, `user-select: none` on buttons, `overscroll-behavior: contain` on dialogs and menus, and the `prefers-reduced-motion` override for CSS animation. Because the tap highlight is off, every tappable control needs its own `:active` state.
- **Class-name-only packages:** `packages/bookings-web` ships markup and class names; the host app's CSS styles it (`apps/web/bookings/src/app/booking.css`). A missing focus ring or hover state is a finding against the host stylesheet, not the component.
- **Motion library:** `gaa-admin` and `elections` wrap the app in `MotionConfig reducedMotion="user"`. `gms` no longer loads the motion library: its phone menu fades with CSS keyframes inside a `prefers-reduced-motion: no-preference` block in `apps/web/gms/src/app/globals.css`, and new `gms` motion is CSS first (page weight, #2717). Warning and CAP surfaces use plain CSS transitions on purpose. A comment that explains a motion choice (the page transitions in `gms` and `gaa-admin`) is a recorded decision: raise it with the owner, do not remove it.
- **Toasts:** `toast()` from `sonner` shows nothing unless the app mounts one `<Toaster />` at its root (`auth`: `src/app/providers.tsx`; `gaa-admin`: `AppToaster` in the root layout). Before adding `toast()` to another app, mount its Toaster; never mount a second one.
- **Design rules learned in review** go into the lane spec, or `docs/design-system.md` when they apply to every app. Do not create a root `DESIGN.md`.
- **Third-party design skills** (vendored in `.claude/skills` or personal) are advisory. Where one proposes a palette, typeface, easing value or copy style that differs from the lane spec and token contract, the lane spec and token contract win.

## Form patterns (React 19)

- An uncontrolled `<form action={fn}>` is reset by React 19 after the action settles, even on a refusal, which wipes what the user typed. For `useActionState` forms whose success redirects or unmounts, submit through `onSubmit` + `startTransition` (`keepValuesOnSubmit`, `apps/web/bookings/src/lib/keep-values.ts`); otherwise return the submitted values from the action and use them as `defaultValue` (the studio Settings forms use `keepTyped`, `settings-ui.tsx`).
- A page-level form that only has `onSubmit` falls back to a native GET before hydration, which puts passwords and personal data in the URL. Disable its submit until hydrated (`useHydrated()`, `use-hydrated.ts` in the auth and bookings apps). Never rely on a handler that has not attached yet. The bookings studio forms that render at page load (New booking and the Settings forms) wait for `useHydrated()`.

## Telemetry, Sentry and monitoring

- Only the `area`, `digest` and `request_id` tags survive the privacy scrubber; `reportError` skips expected 4xx responses through the shared `shouldReportError` rule.

- Sentry: owner-approved shared projects for this repo are `grenmet-staging` and `grenmet-production`; route only through the matching environment secret, never cross-environment fallback. Preserve existing reporting during migration.
- **Telemetry rollout:** verify dev → staging → production, with app/environment mappings in `packages/ui/src/lib/service-catalogue.json`; missing mappings disable collection, never fall back to another owner’s project.
- **Public browser analytics:** collect only on production `barrels.gd` and its public subdomains; staging and previews must stay disabled even if legacy provider IDs exist. See `docs/operations/analytics-monitoring.md`.
- **Monitoring ownership:** manage provider configuration, host probes and backup/restore jobs through reviewed CI/CD; activation and evidence gates are in `docs/operations/analytics-monitoring.md`.

## Code style details

- Use `cn` for conditional utilities and caller `className`, but keep custom `text-*` size and colour pairs intact where `cn` would merge them.
- Repo-wide `pnpm fix` reformats unrelated in-progress files; use it only deliberately (for example after a dependency bump).
- Other gates: `pnpm docs:check-links && pnpm docs:check-portfolio && pnpm test:docs` (docs), `pnpm design-system:check` (tokens), `./scripts/format.sh` (Ruff fix and format, from `apps/api/fastapi`).

## CI/CD details

- Docker image names in GitHub workflows must be lowercase.
- Pin all GitHub Actions to SHAs, not tags.
- After modifying Biome config, verify both `assist` and `formatter` override keys; Linux CI formatting can differ from macOS.
- `outputFileTracingRoot` in Next.js config must be top-level, not inside `experimental`.
