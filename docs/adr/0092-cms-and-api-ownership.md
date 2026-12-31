# ADR-0092: The API owns what is issued, measured or timed; the CMS owns words, pictures and placement

**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-23

## Status

Accepted 2026-12-23 (#1149) as a record of the rule that the code already follows. Related:
[ADR-0003](0003-domain-databases.md) (separate databases),
[ADR-0015](0015-retire-hono-python-backend.md) (backend logic is Python, the CMS is the
exception), [ADR-0033](0033-data-ownership.md) (GMS owns its data).

## Context

The weather site shows two kinds of content side by side. Forecasts, warnings and
observations come from GMS Admin through the API. News, desk posts, questions and pictures
come from the CMS. The two have a database each. When it was not clear which of them owns
something, it was kept in both or tied to the wrong thing: a picture was attached to one
forecast and disappeared with the next issue, and a forecaster appeared under two names.

## Evidence

- **Facts** (high confidence): the CMS stores the address of a product or a warning, and
  the site reads the product itself anew. No collection has a field for a figure, a level
  or an issue time (`docs/web/cms-reference.md`).
- **Facts** (high confidence): card pictures belong to a kind of card
  (`packages/gms/src/card-pictures.ts`), and the name under a post is the one that the API
  gives (`shown_name`).
- **Facts** (high confidence): the site shows its forecasts and warnings when the CMS does
  not answer, and the CMS parts one by one when only some of them can be read.
- **Interpretation** (high confidence): a number that is written in two places is wrong in
  one of them after the next issue. For a warning that is a safety matter.

## Options considered

1. **One owner for each thing, joined on the page (chosen).** No number is kept twice.
   Neither system needs the other to work. The price is that nothing can be joined in one
   database query, and a link can point to something that is gone.
2. **Products in the CMS too.** Editors would have one place for everything. But the CMS
   would then have to know approvals, versions, corrections and the exchange with other
   weather services, which the API does already, and every product would exist twice.
3. **No CMS; words and pictures in the API.** One database. But an editor, a media library,
   drafts and previews would have to be built and kept, for no gain to the reader.

## Decision

1. **The API owns what the office issues, measures, tags or times**: observations,
   forecasts, bulletins, warnings, their levels, sectors and times, and who a person is and
   what they may do. It is changed in GMS Admin or in the warning desk.
2. **The CMS owns words, pictures and placement**: posts, questions, pictures and their
   credits, what leads a section, what is pinned and until when, and which sections are
   hidden for now.
3. **The CMS never keeps a copy of a figure, a level or an issue time.** It keeps the
   address, and the site reads the rest from the API.
4. **What should outlast an issue belongs to a kind of card or to a section**, never to the
   id of one issue.
5. **A list that both sides need lives once in `packages/gms`** (product kinds, issue
   times, sectors, card pictures, homepage sections), and a test on each side uses it. Where
   the API keeps the same list in Python, a parity test holds the two equal.
6. **Neither side reads the other's database.** They meet in public feeds and in internal
   routes with a shared secret.

## Consequences

- A new issue never undoes what an editor has set, and an editor cannot change an issued
  number by accident. A correction is made where the product was issued.
- A new homepage section or product kind is one change in `packages/gms`. Keys that the CMS
  has stored need a Payload migration when they are renamed.
- Links to products that are gone have to be looked for (`GET /api/broken-links` in the
  CMS), because no database does it.
- A new field is placed by one question: does the office issue, measure, tag or time it?
  Then it belongs to the API.
