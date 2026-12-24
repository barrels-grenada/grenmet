# Product principles

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

Barrels Grenada builds and owns the software. The Grenada Airports Authority
(GAA) is a client, and the Grenada Meteorological Service (GMS) is its
meteorological department. These principles say what every screen and route is
built to. Some are not yet true everywhere: a gap is work to close, not a
precedent.

- **Warnings and safety come first, never hidden, decorated or animated away.**
  So that a person in danger sees the warning before anything else.
- **Reading public information needs no account; doing something needs a Barrels account.**
  So that nobody has to sign up to be safe, and every other action has an owner.
  The approved exceptions, such as weather and warning alerts on a phone, are
  listed in [the account audit](security/account-required-audit.md).
- **Nobody types what the system can work out, and the forecaster may always change it; the worked-out and the issued value are both kept.**
  So that typing errors fall, judgement stays with the person and every change can be traced.
- **Staff screens never rearrange themselves.**
  So that hands find the same control in the same place during an event.
- **Phone first, fast on a weak connection, and work done without signal is kept.**
  So that the app works where the work happens.
- **Everyone starts with no access and gets only what their job needs, from their own organisation's administrator.**
  So that each person can do their job and no more, decided by those who know them.
- **One observation, entered once, feeds everything.**
  So that two screens never disagree about the same reading.
- **Predicted, provisional and official are always labelled as what they are.**
  So that nobody acts on a guess as if it were confirmed.
- **An unknown is shown as unknown, never as "all clear".**
  So that a failed feed cannot reassure anyone.
- **Clients own their data.**
  So that GAA and GMS stay in control of what Barrels processes for them.
- **Unfinished features stay switched off.**
  So that what people see is something they can rely on.
- **One shared way of doing a thing, not five.**
  So that a fix or improvement reaches every app at once.
- **Every error becomes a check.**
  So that the same mistake cannot happen twice.

## Where the detail lives

- Look and behaviour of each app: [design specs](design/) and the
  [design system](design-system.md).
- What we protect: [security baseline](security.md).
- Decisions: [data ownership](adr/0033-data-ownership.md),
  [observation store and publish gate](adr/0032-canonical-observation-store-and-publish-gate.md),
  [warning lifecycle](adr/0007-cap-warning-lifecycle.md),
  [access model](adr/0080-barrels-access-model.md),
  [feature flags](adr/0020-feature-flags-with-success-metrics.md) and the
  [full list](adr/README.md).
