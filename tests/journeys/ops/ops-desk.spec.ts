import { expect, test } from "@playwright/test";
import { ORGANISATION_SLUG, opsContext } from "./ops-session";

// Journey (#1887): a duty manager signs in (through the API, as the other app
// journeys do), reads the Now view, adds an ops log entry, opens it from the log
// screen and adds an update, then reports an exercise incident, opens it from the
// incident list, records an action and closes it. The update, the action and the
// close are plain HTML form posts, so they also run with scripts off; the journey
// only reads their outcome from the page they redirect back to.

const NOW_TITLE = /grenada airports authority, now/iu;
const ENTRY_ADDED = /entry added/iu;
const UPDATE_ADDED = /update added/iu;
const INCIDENT_OPENED = /incident opened/iu;
const ACTION_RECORDED = /action recorded/iu;
const INCIDENT_CLOSED = /^incident closed\.$/iu;
const ERROR_BOUNDARY = /something went wrong/iu;
const LOG_URL = /\/gaa\/log$/u;
const ENTRY_URL = /\/gaa\/log\/entries\/[\w-]+$/u;
const INCIDENT_URL = /\/gaa\/incidents\/[\w-]+$/u;

test("a duty manager works the ops log and the incident pages", {
  tag: ["@journey-ops-desk"],
}, async ({ browser }) => {
  const context = await opsContext(browser);
  test.skip(
    !context,
    "Not the browser-journeys API (fails in CI: isJourneyStack, #4342)."
  );
  if (!context) return;
  const run = Date.now().toString(36);
  const entryText = `E2E runway inspection ${run}`;
  const updateText = `E2E inspection finished ${run}`;
  const incidentTitle = `E2E exercise bird strike ${run}`;
  const actionText = `E2E fire crew stood by ${run}`;
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const base = `/${ORGANISATION_SLUG}`;
    const main = page.getByRole("main");

    // The Now view.
    await page.goto(base);
    await expect(page.getByText(NOW_TITLE)).toBeVisible();
    const aviationPanel = page.getByRole("region", {
      name: "Aviation warnings",
    });
    await expect(aviationPanel).toContainText(
      "Aviation warnings are not switched on for this organisation."
    );
    await expect(aviationPanel).not.toContainText(
      "No active aviation warnings"
    );
    const publicPanel = page.getByRole("region", {
      name: "Public weather warnings",
    });
    await expect(publicPanel).toBeVisible();
    // The public list was read: a panel that says it cannot be fails here.
    await expect(publicPanel).not.toContainText("cannot be read");
    await expect(publicPanel).toContainText(
      "No public weather warnings in effect"
    );
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);

    // Add an entry from the Now view.
    await page.getByLabel("What happened").fill(entryText);
    await page.getByRole("button", { name: "Add entry" }).click();
    await expect(page.getByText(ENTRY_ADDED)).toBeVisible();

    // The ops log lists it; open it and add an update.
    await main.getByRole("link", { name: "Ops log", exact: true }).click();
    await expect(page).toHaveURL(LOG_URL);
    await page.getByRole("link", { name: entryText }).click();
    await expect(page).toHaveURL(ENTRY_URL);
    await expect(page.getByText(entryText)).toBeVisible();
    await page.getByLabel("Update", { exact: true }).fill(updateText);
    await page.getByRole("button", { name: "Add update" }).click();
    await expect(page.getByText(UPDATE_ADDED)).toBeVisible();
    await expect(page.getByText(updateText)).toBeVisible();

    // Report an exercise incident from the Now view.
    await page.goto(base);
    await page.getByLabel("Title").fill(incidentTitle);
    await page.getByLabel("This is an exercise").check();
    await page.getByRole("button", { name: "Open incident" }).click();
    await expect(page.getByText(INCIDENT_OPENED)).toBeVisible();

    // The incident list and the incident page.
    await main.getByRole("link", { name: "Incidents", exact: true }).click();
    await page.getByRole("link", { name: incidentTitle }).click();
    await expect(page).toHaveURL(INCIDENT_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: incidentTitle })
    ).toBeVisible();
    await page.getByLabel("What was done").fill(actionText);
    await page.getByRole("button", { name: "Record action" }).click();
    await expect(page.getByText(ACTION_RECORDED)).toBeVisible();
    await expect(page.getByText(actionText)).toBeVisible();

    // Close it: the exercise has no required checklist item.
    await page.getByRole("button", { name: "Close incident" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: INCIDENT_CLOSED })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Record action" })
    ).toHaveCount(0);

    // Wall mode shows how many log entries, never their text, and has no forms.
    await page.goto(`${base}?wall=1`);
    await expect(page.getByText(entryText)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add entry" })).toHaveCount(
      0
    );

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("someone who is signed out is sent to sign in", {
  tag: ["@journey-ops-desk"],
}, async ({ request }) => {
  // The sign-in hand-off goes on to the auth app, which this journey does not
  // run, so read the first redirect instead of following it.
  const response = await request.get(`/${ORGANISATION_SLUG}`, {
    maxRedirects: 0,
  });
  expect([302, 303, 307, 308]).toContain(response.status());
  expect(response.headers().location).toContain("/signin");
});
