# verify trigger cases

Written with the skill; not yet checked in fresh Claude Code and Codex sessions (see docs/agents/skill-standard.md → Testing).

## Should trigger

- The leave form change is built. Check it works before you commit.
- Verify the new warnings route in the running app.
- Are you sure the dashboard change works? Try it.

## Should not trigger

- Fix the typos in docs/security.md. (docs only)
- Start the bookings app so I can look at it. (preview)
- Why is the API test job red? (ci-triage)

## Expected behaviour

Says first when it does not apply. Otherwise uses the running servers, never starts a second one, signs in only as a seeded test person, walks the screen at 390 and 1280 px in light and dark or calls the route, tries to break it and reports what was run, seen and not checked.
