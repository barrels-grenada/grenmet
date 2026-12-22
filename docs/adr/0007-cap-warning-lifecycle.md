# ADR-0007: Model Warning Operations With A CAP-Aware Lifecycle

> **Note, 22 December 2026:** the rule that a different person must approve a
> CAP alert has been replaced. A warning's author may approve and publish it while the CAP approval policy allows self-approval (on by default for GMS), and a second person is asked to review it afterwards (not enforced): [ADR-0023, amendment of 20 December 2026](0023-cap-approval-before-publish.md#amendment-2026-12-20-self-approval-follows-the-policy-with-a-follow-up-review).

## Status

Accepted; approval gate changed by
[ADR-0013](0013-cap-alert-self-publish-and-bulletin-linkage.md) and then
[ADR-0023](0023-cap-approval-before-publish.md), including its amendments. The CAP-XML snapshot, audit
trail, and public-feed decisions below stand.

## Context

GMS warning products need structured content, review, approval, publication, public feeds, XML snapshots, and auditability.

## Decision

Use a CAP-aware lifecycle in FastAPI: draft, submitted, approved, published, expired, and cancelled. Store CAP XML snapshots and audit events. Expose public CAP feeds separately from authenticated management routes.

## Consequences

- Warning records are operational records and should not be casually deleted.
- Permission checks govern lifecycle transitions.
- Publication requires successful validation before XML snapshot generation.
- Public feeds can serve website, map, RSS, and CAP XML consumers.
- Multi-channel dissemination is only durable job-event creation until a worker is deployed.

