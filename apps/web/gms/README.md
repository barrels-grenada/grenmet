# gms (`@barrelsgd/web-gms`)

Public weather dashboard for the Grenada Meteorological Service. Port **3003**. No database of its own: forecasts, products and warnings come from FastAPI (`pnpm start`); without it the pages show an "unavailable" notice, never an all-clear.

Primary GMS public-facing platform and the public web reference app for the Barrels design system v1.

See [AGENTS.md](./AGENTS.md) for route structure, forecast conventions, and migration targets.
See [docs/web/development.md](../../../docs/web/development.md) for startup commands.
See [docs/design-system.md](../../../docs/design-system.md) for the compliance guide.
