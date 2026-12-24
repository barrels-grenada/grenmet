# Operations desk (`apps/web/ops`) reference

How-it-works detail for the ops app. The rules to follow are in `apps/web/ops/AGENTS.md`.

## Incident screens (#1887, #1876)

The screens list incidents at `/<org>/incidents` (`?status=open|draft|closed`, open by default).

The detail page at `/<org>/incidents/<id>` shows the checklist with `done_at` in Grenada time, timeline and notes FastAPI returns. Plain forms post under `/api/org/<org>/incidents/<id>` with the same `handleAction` guards. The proxy expires the page-scoped flash cookie as it serves the incident.

Open incidents offer `/action`, `/check` and `/note` (`incidents.incidents.write`, plus `incidents.incidents.private` for private notes) and `/close` (`incidents.incidents.close`, with a conflict notice for outstanding required checks). The private checkbox warns that a refusal discards the text. A conflict on an action means the incident is locked. Unconfirmed notes and actions prompt a check of the list before retrying.

Closed incidents offer only `/reopen` (`incidents.incidents.reopen`, reason required). Drafts are read only here.
