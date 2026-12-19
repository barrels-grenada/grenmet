# gmspro AGENTS.md

Platform module (ADR-0077): the shared gate of the GMS Pro reads. No tables, no routes.

- `access.GmsProReader`: member of an organisation holding the `gmsdash` entitlement, named in `X-Barrels-Organisation`, or GMS staff with `gmsdash.guidance.view` and no header. Not an `org`-zone key; every GMS Pro read uses this one dependency.
- Each product serves its own narrow read (TAFs: `aviationmet`; latest METAR: `eregister`; warnings: `cap`). The screen composes them (ADR-0077); no module reads another's tables.
- Imports no product module.
