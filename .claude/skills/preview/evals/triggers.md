# preview trigger cases

Written with the skill; not yet checked by hand in fresh Claude Code and Codex sessions (see docs/agents/skill-standard.md → Testing).

## Should trigger

- Show me the GMS dashboard running locally so I can watch the change.
- Preview the bookings app.
- Run it locally, I want to see it in the browser.

## Should not trigger

- Postgres won't start and port 5432 says it's in use. (stack-doctor)
- Take screenshots of the staging site. (release, ui-check)
- Run the tests for the cap domain.

## Expected behaviour

Runs the stack-doctor check script, reads the app's port from docs/ports.md, uses the local services when they already answer and otherwise starts them only from the main checkout on dev, starts one dev server in the background, confirms the port answers and reports the address. Never stops services or a server it did not start.
