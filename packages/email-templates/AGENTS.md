# @barrelsgd/email-templates — agent context

React Email templates (`bookings-price-notice`, `card`, `cap-alert`, `letter`, `newsletter`, `notification`, `organisation-invitation`, `reset-password`, `subscription-confirm`, `superuser-invitation`, `welcome`) with `renderTemplate(name, props)` → `{ html, subject, text }`.

## How email is rendered

FastAPI (`src/email.py`) POSTs to the auth app's `/api/email/render` (`EMAIL_RENDER_URL`, guarded by the `x-email-render-secret` header). That route (`apps/web/auth/src/app/api/email/render/route.ts`) calls `renderTemplate`. FastAPI falls back to Jinja templates in `apps/api/fastapi/email-templates/build` when rendering isn't configured.

## Rules

- Adding a template: add the component, extend `TemplateName` and the `renderTemplate` switch, export it from `index.ts`, and update the FastAPI caller. Keep the Jinja fallback in step or document that it's missing.
- Use `src/components/palette.ts` for inline email colours. The palette test checks the fallback copies.
- Product/client branding is supplied by the caller; templates stay brand-neutral.
- Props arrive as untyped JSON from FastAPI. Validate required fields before rendering.
- `letter` (`src/letter.tsx`): a personal note from a named Barrels person, for Barrels-sent mail only. No Jinja fallback. Sender identity: `staff_sender_identity(first_name, reply_to)` in `apps/api/fastapi/src/email.py` gives "<First> from Barrels" and the staff Reply-To.

## Newsletter (ADR-0052)

`newsletter` (`src/newsletter.tsx`) is the daily climate digest: alerts in effect, then a
forecast summary, then flagged posts, with the recipient's own one-click unsubscribe link.
The subject comes from the caller (`subject` prop). Its Jinja fallback is
`apps/api/fastapi/email-templates/build/newsletter.html`, which is **hand-written** because
the repo has no MJML compiler in its catalog; keep it in step with the React template.
Tests: `src/render.test.ts` (`pnpm test` in this package).

## Bookings price notice (#2898)

`bookings-price-notice` (`src/bookings-price-notice.tsx`) is the `letter` with its words filled from the price list: the caller passes the minor units read from `GET /billing/public/plans/bookings`, the business's login count, the old flat price and the first-invoice date, and nothing is typed in the template. It is not sent automatically; the owner step is in `docs/operations/bookings-pricing-runbook.md`. No Jinja fallback; the sender is `apps/api/fastapi/src/bookings/price_notice.py` (dry run unless `--send`). Tests: `src/bookings-price-notice.test.ts`.
