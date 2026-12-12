# Integration events

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-07

Typed events between API modules (#2886; ADR-0078, ADR-0079 decision 6). Code:
`apps/api/fastapi/src/integration_events.py`. Tests:
`apps/api/fastapi/tests/test_integration_events.py`.

When one module must react to what another did (a weather warning reaching airport operations), the publisher declares the event and the consumer declares its handler; neither imports the other.

- **Declare** in the publisher's manifest: `events=(EventDef("wxwatch.warning_issued", "src.wxwatch.events:WarningIssued"),)`. The name is `<domain>.<what_happened>` (more dotted parts are allowed, as in `a.b.c`); the schema is a `src.models.BaseModel`. Add a new event (or raise `version`) rather than change a published payload.
- **Publish** in the transaction that made the change: `await integration_events.publish(session, publisher="wxwatch", event=..., data=WarningIssued(...), key=f"{warning.id}:{warning.revision}")`. An event the publisher's manifest does not declare raises `UndeclaredEvent`; a payload that does not fit the schema raises `ValidationError`. One outbox row per consumer is written; the same `key` gives the same event id, so a repeat adds nothing. The key names one occurrence: include the revision when a record can change and publish again (a second publish under the same key is dropped). A schema may only gain optional fields; anything else is a new event or version.
- **Consume** in the consumer's manifest: `consumes=(EventConsumer("wxwatch.warning_issued", "src.operations.events:on_warning"),)`, an `async def on_warning(session, event: IntegrationEvent)`. The worker records a receipt `(consumer, event id)` in `platform.integration_event_receipt` and runs the handler in one transaction, so an event that arrives twice changes nothing the second time. A handler never commits or calls `end_transaction`: a handler that commits and then fails leaves its receipt behind, and the retry skips the event. Mail or a provider call goes on its own outbox topic, which the handler enqueues and the outbox delivers after the commit; that delivery must tolerate a repeat itself. A payload that no longer fits its schema is dead at once, and its failure is logged with the error's class only, never the payload's values.
- `EventCatalogue.from_domains` checks the manifests (a test runs it on `DOMAINS`): names start with their domain, nothing is declared twice, every consumed event is declared, no module consumes its own event. The worker resolves every schema and handler path at startup. Tests: `tests/test_integration_events.py`.
