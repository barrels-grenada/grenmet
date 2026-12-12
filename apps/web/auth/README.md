# auth (`@barrelsgd/web-auth`)

Shared sign-in gateway for all Barrels web apps. Port **3000**. No database of its own: sign-in calls the FastAPI auth API (`AUTH_API_URL`), so run `pnpm start` first.

Every other app redirects here for authentication. Does not handle any domain logic — auth flows only.

See [AGENTS.md](./AGENTS.md) for session model, route structure, and key conventions.
See [docs/web/development.md](../../../docs/web/development.md) for startup commands.
