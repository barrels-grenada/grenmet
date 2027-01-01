# The sign-in session in the phone apps

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-24

Every signed-in phone app keeps its own session class. This page records where the
copies differ, why, and how they move into one class in `packages/pwa-kit`. Rules:
ADR-0061 (tokens), ADR-0086 (one front door, 30 days on the phone).

## What every copy does

- The access token stays in memory. The session token is in `localStorage` under
  `<app>.session`, and every renewal replaces it.
- One renewal at a time across the app's windows (Web Lock `<app>.session.refresh`),
  always with the newest stored token.
- A renewal that answers after a sign-out or another sign-in is revoked, not stored.
- A sign-in on a phone that holds another session replaces it under the lock and
  revokes it on the server.
- A sign-out names the person the screen shows. If somebody else signed in since,
  nobody is signed out and nothing is deleted.
- Sign out sends only `session_token` and ends only that phone app's session.
  Online, `/signed-out?app=<key>&device=1` offers "Sign out of Barrels on this phone"
  to end the account session and the other apps opened in this browser.
- After a sign-out or an ended session, the next sign-in asks for a fresh credential.

## Where the copies differ

| | Salesbus | Shop Keeper | Janitor | Staff bus |
| --- | --- | --- | --- | --- |
| Somebody else signed in in another window | this window ends and names them (`onEnded("replaced", email)`) | the same | this window goes on as the new person (`onReplaced(person, before)`) | as Janitor, also by id alone |
| Chosen business in `localStorage` | yes, goes with the session | yes | none | none |
| Who is signed in | id, email | id, email | id, email, full name | id, email, full name |
| Id kept on the phone (`<app>.owner`) | no | no | no | yes, to open without signal |
| Refuses a sign-in it will not keep (`discard`) | no | no | yes | yes |
| Sign-out empties the screen | after the server answered | the same | the same | before the server is asked, so that a late answer finds nobody |
| Told after every renewal | no | no | no | yes (`onPerson`), and the server clock |
| Storage it accepts | get, set, remove | also lists keys, for the sweep of stored sales | get, set, remove | get, set, remove |

Shop Keeper's class is Salesbus's with other names, `userId()`, the key listing
and an exported `browserSessionStorage`.
The rest of the text differences between those two are comments.

### Why the second window behaves in two ways

Salesbus and Shop Keeper hold a sale or a visit on the screen that belongs to the
business and the person. Going on as somebody else would send it in the wrong name,
so the window stops. Janitor and the staff bus store waiting work under the person's
id, so the window can move to the new person while the first one's work stays theirs.

The reason above is read from the code and its comments (#3780, the shared-phone
repairs of December 2026). It is not written down as a decision anywhere else.

### Differences with no reason found

- Janitor and the staff bus do not mark a token taken from another window as stored
  (`persisted`). Salesbus and Shop Keeper do. It matters only where the first write to
  storage had failed.

## The shared class

`PhoneSession` in `@barrelsgd/pwa-kit/lib/phone-session` has the behaviour of the
Salesbus column. The kit has no API client, so the app passes the two calls
(renew, sign out) and its own name. Storage keys and the lock keep their names:
people stay signed in through the change, and an old window and a new one still take
turns.

| App | State |
| --- | --- |
| New products (`scripts/product`) | on the shared class, through the Parking files they copy |
| Salesbus | on the shared class |
| Parking | on the shared class |
| Shop Keeper | next, once Salesbus has run on staging: needs `userId()` and the key listing |
| Janitor, staff bus | last: need the second behaviour as an option, `discard`, the full name and the stored id |

Do not add the options before the app that needs them moves.
