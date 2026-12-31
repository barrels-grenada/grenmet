# ADR-0091: HR documents accept PDF and images; content scanning is added on named triggers

**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-22

## Status

Accepted 2026-12-22 (#2922). Decided by the sprint lead as a reversible choice; the owner
can change it at any time. Related: [ADR-0033](0033-data-ownership.md) (GAA owns its staff
data), [ADR-0079](0079-airport-and-met-ecosystem.md) (Barrels HR).

## Context

HR keeps staff documents such as contracts, licences and certificates as evidence. They
have to open the same way years later, on any device. Two questions were open: which file
formats a new document may have, and whether a content-scanning service is part of the
upload path.

## Evidence

- **Facts** (high confidence): documents are filed one at a time by signed-in staff who
  hold the HR document key. Each file is checked against its declared type by its content
  and by its extension, and is limited in size. Every download is an attachment through a
  short-lived signed link and is audited (`docs/api/hr-reference.md`).
- **Facts** (high confidence): the categories open today are contract, identification,
  certificate, licence, qualification and signed form. Confidential categories and form
  attachments are refused.
- **Interpretation** (best practice, high confidence): a short list of formats, checked by
  content, is the first control for uploads. PDF and images suit records because they look
  the same everywhere and are not meant to be edited.
- **Uncertainty** (medium confidence): how many staff keep papers only as Word or Excel
  files. If saving as PDF first proves to be a real obstacle, conversion on the server is a
  separate decision.

## Options considered

1. **PDF and images only, scanning on named triggers (chosen).** Small change, nothing new
   to run, and a short list of formats to check. Staff save a Word or Excel document as PDF
   before they file it.
2. **PDF and images, plus a scanning service now.** Adds a service to run, update and
   monitor, a "waiting for scan" state, and a rule for when the service is away. The way
   documents are filed today does not call for it.
3. **Keep Office formats and convert them on the server.** Staff change nothing, but the
   stored file is no longer the one the person filed, and conversion is a service of its
   own.

## Decision

1. **A new HR document is a PDF or an image** (PNG, JPEG, WebP or TIFF). The content
   decides, together with the declared type and the extension. The check recognises the
   format and does not validate the whole file. A refusal of a type or an extension names
   the accepted formats, and the form says before the choice that a Word or Excel document
   has to be saved as PDF first and a phone photo as JPEG.
2. **Documents already filed stay as they are.** They are evidence: they are not converted
   or removed, and they still download as attachments with their own extension.
3. **No content-scanning service is added now.** The question is reopened, before the
   change that causes it is released, when one of these is planned:
   - uploads by people who are not signed-in staff, or bulk uploads and imports;
   - attachments on HR forms;
   - confidential categories (medical, disciplinary, appraisal);
   - a wider list of formats;
   - a larger host, or a managed scanning service that takes away most of the running cost.

## Consequences

- One more step for a person who holds a Word or Excel file: save it as PDF.
- `ALLOWED_CONTENT_TYPES` (new uploads) and `STORED_CONTENT_TYPES` (downloads) in
  `src/hr/documents/service.py` are separate. A format may leave the first; it never leaves
  the second while a stored document uses it.
- Work on any trigger above starts by reopening this record. A scanner then needs its own
  design: the waiting state and its migration, downloads held until a file is clear, and
  what happens during an outage.
- This record covers HR documents only. Other upload routes keep their own rules.
