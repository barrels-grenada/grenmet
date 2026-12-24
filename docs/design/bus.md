---
colors:
  white: "#ffffff"
  ink: "#111111"
  surface: "#f4f4f4"
  rule: "#d6d6d6"
  muted: "#55595f"
  blue: "#0a66ff"
  stop: "#b42318"
  dark-background: "#0e0e0f"
  dark-blue: "#4d8dff"
---

# Bus

The phone app of a staff bus service (`apps/pwa/bus`, `bus.barrels.gd`, ADR-0079,
#2895): drivers run their day, staff see their next bus. It is a Barrels product,
so it wears the Barrels **Plain** brand (the palette and type of
`docs/design/janitor.md`), set once in `apps/pwa/bus/src/styles/app.css`. No client
marks, no `--gm-*`.

## Who and where

- **A driver** in the seat, often before sunrise, one thumb, only while the bus
  stands at a stop. First on screen: the next stop and its time.
- **A rider** at home or at a dark stop at 4:30 am, one hand, a bag in the other.
  First on screen: the next bus at my stop, and how sure that is.

Text is 16 px or more, controls 48 px or more, main controls 56 px, the driver's
one big button 104 px and always in the same place. Everything a hand needs is at
the bottom. No state is told by colour alone.

## How sure a time is

| Look | Words | Meaning |
| --- | --- | --- |
| Dashed box | "By the timetable" | A plan. Nobody has seen the bus. |
| Filled blue box | "Passed <stop> at <time>" | A driver marked it. The delay is the one at that stop. |
| Red outline | "Has not started, 11 minutes late", "Do not rely on this time" | Act now: the next bus and a number to call follow. |

The app never estimates an arrival. An unconfirmed time carries a question mark on
the figure itself. "about" marks a stop with no fixed time.

## Rules the screens keep

- Times are Grenada time whatever the phone is set to, and a wrong phone clock is
  corrected by the server's time.
- A failed load never looks like a free day or like "no bus".
- A mark is on screen at once and keeps the time it was made. What waits, what was
  refused and what became too old to send is said in words.
- A bus that is early at a stop with a fixed time waits: the big button is away
  until that time.
- A button that cannot work is not shown. The last stop, an ended run and a
  check-in can be taken back for as long as the server allows it; then the button
  goes. A press that came too late says so and that nothing changed.
- Ending a run before its last stop asks once, because riders lose sight of the bus
  at that moment. The only other questions stand before work that was not sent is
  deleted, and each says how much and whose (ADR-0086, the rules on a shared phone).
- A cancelled bus stands above the next one, with the reason Transport gave. For a
  driver it is never the next run and has no start button.
- A stop that was sent late says so: the bus may be further on.

## Screens

Driver: Today, before the start, under way, early at a stop, last stop, ended,
ended early, cancelled, run taken away. Rider: my stop, next bus (planned, seen, not
started, not confirmed, cancelled, last bus gone, holiday, saved times), on the bus,
times. Both: Me,
sign-in, somebody else signs in while work waits, still signed in, no role.
