# Email Templates

Jinja HTML templates the FastAPI application falls back to when React Email
rendering is not configured. The primary renderer is `@barrelsgd/email-templates`
(`packages/email-templates/AGENTS.md`): `src/email.py` posts to the auth app's
`/api/email/render` when `EMAIL_RENDER_URL` is set, and otherwise renders the
matching file from `build/` with Jinja.

## Structure

```text
email-templates/
├── src/              ← MJML source files (edit these)
│   ├── cap_alert.mjml
│   ├── new_account.mjml
│   ├── notification.mjml
│   ├── organisation_invitation.mjml
│   ├── reset_password.mjml
│   ├── subscription_confirm.mjml
│   └── test_email.mjml
└── build/            ← HTML used by the app at runtime
    ├── (one .html per .mjml above)
    ├── newsletter.html             ← hand-written, no MJML source
    └── superuser_invitation.html   ← hand-written, no MJML source
```

Edit the `.mjml` source and compile it to HTML; do not edit a compiled file in
`build/` directly. `newsletter.html` and `superuser_invitation.html` have no
MJML source and are edited by hand; keep them in step with their React Email
templates.

## Editing and building

Install the MJML CLI (one-time):

```bash
npm install -g mjml
```

Compile a single template:

```bash
mjml email-templates/src/new_account.mjml -o email-templates/build/new_account.html
```

Compile all templates:

```bash
cd email-templates/src
for file in *.mjml; do
  mjml "$file" -o "../build/${file%.mjml}.html"
done
```

After compiling, commit both the `.mjml` source and the `.html` output.

Preview templates live at [mjml.io/try-it-live](https://mjml.io/try-it-live).

## Template variables

| Template | Variables |
|---|---|
| `new_account` | `project_name`, `username`, `link` |
| `reset_password` | `project_name`, `username`, `valid_hours`, `link` |
| `test_email` | `project_name`, `email` |
| `notification` | `project_name`, `title`, `body` (optional), `link_url` (optional) |
| `cap_alert` | `projectName`, `listName`, `label`, `event`, `headline`, `severity`, `urgency`, `certainty`, `areas`, `effective`, `expires`, `instruction` (the last four optional), `alertLink`, `capLink`, `unsubscribeLink` |
| `organisation_invitation` | `projectName`, `organisationName`, `inviterName`, `roleLabel`, `validDays`, `acceptLink` |
| `subscription_confirm` | `projectName`, `listName`, `confirmLink`, `unsubscribeLink` |
| `superuser_invitation` | `projectName`, `inviterName`, `validHours`, `acceptLink` |
| `newsletter` | `projectName`, `listName`, `subject`, `headline`, `dateLabel`, `alerts`, `forecastLines`, `posts`, `hurricaneMode`, `testNotice`, `preferencesLink`, `unsubscribeLink` |

## Testing

Send a test email via the API (needs a superuser token, or a holder of `operations.test_email.send` with a two-step session; five a minute, and five an hour to one mailbox):

```bash
curl -X POST -H "Authorization: Bearer $TOKEN" \
  "http://localhost:8000/api/v1/utils/test-email/?email_to=test@example.com"
```

View the result in Mailpit: `http://localhost:1080`

## Troubleshooting

**Templates not found at runtime:**

```bash
docker compose exec api ls -la /app/email-templates/build/
```

**MJML build errors:**

```bash
mjml --validate email-templates/src/new_account.mjml
```

**Email not sending:**

```bash
docker compose logs -f api
```
