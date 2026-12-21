import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { newRunId, processEnv } from "../../../../tests/kit";
import { CAP_ORIGIN, deskContext } from "./desk-session";

// The warning lifecycle in the CAP desk (#4181, ported from the gaa-admin
// journey removed with #2277): a forecaster saves a draft, validates it,
// requests review, approves and publishes it, sees it in the public feed,
// issues an Update and publishes that, then cancels it. The draft is saved
// through the desk's own proxy route (the editor's area and hazard pickers have
// their own tests). Runs only on the browser-journeys stack.

const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
const API_ORIGIN = API_URL.replace(/\/api\/v1\/?$/u, "");
const HEADLINE_PREFIX = "E2E journey warning";
const HOURS = 3_600_000;
const GRENADA = [
  [-61.8, 12.0],
  [-61.7, 12.2],
  [-61.6, 12.1],
  [-61.8, 12.0],
];
const ALERT_PAGE = /\/desk\/alerts\/([0-9a-f-]{36})$/u;
const EDIT_PAGE = /\/desk\/alerts\/([0-9a-f-]{36})\/edit$/u;

interface PublicAlert {
  id: string;
  identifier: string;
  info: { headline?: string | null }[];
  lifecycle_state: string;
}

async function publicAlerts(
  request: APIRequestContext
): Promise<PublicAlert[]> {
  const response = await request.get(`${API_ORIGIN}/api/cap/latest-active`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { data: PublicAlert[] }).data;
}

/** Cancels through the desk's proxy, so a retry never meets an earlier attempt. */
async function withdraw(
  context: BrowserContext,
  alertId: string
): Promise<void> {
  const response = await context.request.post(
    `/desk/api/v1/cap/alerts/${alertId}/cancel`,
    {
      data: { note: "End-to-end journey cleanup" },
      // The proxy refuses a change that does not come from its own origin.
      headers: { origin: CAP_ORIGIN },
    }
  );
  expect(response.status(), "withdrawing the journey's warning").toBe(200);
}

/**
 * Wait for the alert's current state, validate, tick the review box, press the
 * step's button. The state wait matters: the page refreshes after each step,
 * and a validation answered before the refresh is for the old state, so the
 * review box stays disabled.
 */
async function reviewedStep(page: Page, state: string, button: string) {
  await expect(page.getByText(state)).toBeVisible();
  await page.getByRole("button", { name: "Validate", exact: true }).click();
  await expect(page.getByText("Validation passed.")).toBeVisible();
  await page
    .getByLabel("I have reviewed this saved alert and its validation results.")
    .check();
  await page.getByRole("button", { name: button, exact: true }).click();
}

async function publishFromDraft(page: Page) {
  await reviewedStep(page, "Draft. Validate it", "Request review");
  await expect(page.getByText("Review requested.")).toBeVisible();
  await reviewedStep(page, "Awaiting approval.", "Approve");
  await expect(page.getByText("Approved.", { exact: true })).toBeVisible();
  await reviewedStep(page, "Approved. Publishing issues", "Publish");
  await page.getByRole("button", { name: "Publish now" }).click();
  await expect(page.getByText("Published.", { exact: true })).toBeVisible();
}

test("a warning is drafted, published, updated and cancelled in the desk", {
  tag: "@journey-cap-publish",
}, async ({ browser, request }) => {
  const context = await deskContext(browser);
  test.skip(!context, "Not the browser-journeys API (fails in CI, #4342).");
  if (!context) return;
  const headline = `${HEADLINE_PREFIX} ${newRunId(processEnv)}`;
  const live = new Set<string>();
  try {
    // Start clean: withdraw any warning left by an earlier attempt.
    for (const left of (await publicAlerts(request)).filter((alert) =>
      alert.info.some((info) => info.headline?.startsWith(HEADLINE_PREFIX))
    )) {
      await withdraw(context, left.id);
    }

    const now = Date.now();
    const created = await context.request.post("/desk/api/v1/cap/alerts", {
      headers: { origin: CAP_ORIGIN },
      data: {
        sender: "cap@example.com",
        sent: new Date(now - 60_000).toISOString(),
        status: "Actual",
        msg_type: "Alert",
        scope: "Public",
        info: [
          {
            language: "en",
            categories: ["Met"],
            event: "Heavy Rainfall",
            urgency: "Expected",
            severity: "Severe",
            certainty: "Likely",
            effective: new Date(now - 60_000).toISOString(),
            expires: new Date(now + 6 * HOURS).toISOString(),
            headline,
            description: "Heavy rainfall is expected across Grenada.",
            instruction: "Monitor official updates.",
            areas: [
              { kind: "POLYGON", area_desc: "Grenada", polygons: [GRENADA] },
            ],
          },
        ],
      },
    });
    expect(created.status()).toBe(201);
    const draft = (await created.json()) as PublicAlert;

    // A draft is not in the public feed.
    expect(
      (await publicAlerts(request)).filter((alert) => alert.id === draft.id)
    ).toHaveLength(0);

    const desk = await context.newPage();
    const errors: string[] = [];
    desk.on("pageerror", (error) => errors.push(error.message));

    // Check and issue.
    await desk.goto(`/desk/alerts/${draft.id}`);
    await expect(
      desk.getByRole("heading", { level: 1, name: headline })
    ).toBeVisible();
    await publishFromDraft(desk);
    live.add(draft.id);
    await expect
      .poll(
        async () =>
          (await publicAlerts(request)).filter((alert) => alert.id === draft.id)
            .length
      )
      .toBe(1);
    const single = await request.get(
      `${API_ORIGIN}/api/cap/alerts/${draft.identifier}`
    );
    expect(single.status()).toBe(200);
    const xml = await request.get(
      `${API_ORIGIN}/api/cap/${draft.identifier}.xml`
    );
    expect(xml.status()).toBe(200);
    expect(await xml.text()).toContain(headline);

    // Update: starts a draft Update, which is then issued like any warning.
    await desk.reload();
    await desk.getByRole("button", { name: "Issue update" }).click();
    await desk.waitForURL(EDIT_PAGE);
    const updateId = EDIT_PAGE.exec(desk.url())?.[1];
    expect(updateId, "the draft Update's id").toBeTruthy();
    if (!updateId) return;
    live.add(updateId);
    await desk.goto(`/desk/alerts/${updateId}`);
    await expect(desk).toHaveURL(ALERT_PAGE);
    await publishFromDraft(desk);
    await expect
      .poll(
        async () =>
          (await publicAlerts(request)).filter((alert) => alert.id === updateId)
            .length
      )
      .toBe(1);

    // Cancel: a reason is needed, then a confirmation.
    await desk.reload();
    await expect(
      desk.getByRole("button", { name: "Cancel alert" })
    ).toBeDisabled();
    await desk.getByLabel("Cancellation reason").fill("End-to-end journey");
    await desk.getByRole("button", { name: "Cancel alert" }).click();
    await desk.getByRole("button", { name: "Confirm cancellation" }).click();
    await expect(desk.getByText("Cancelled.", { exact: false })).toBeVisible();
    live.delete(updateId);
    await expect
      .poll(
        async () =>
          (await publicAlerts(request)).filter((alert) => alert.id === updateId)
            .length
      )
      .toBe(0);
    expect(errors).toEqual([]);
  } finally {
    // Withdraw what is still published so the next run starts clean; the
    // original may already be superseded by its Update, which is not an error.
    try {
      for (const id of live) {
        const response = await context.request.post(
          `/desk/api/v1/cap/alerts/${id}/cancel`,
          {
            data: { note: "End-to-end journey cleanup" },
            headers: { origin: CAP_ORIGIN },
          }
        );
        expect([200, 409, 422]).toContain(response.status());
      }
    } finally {
      await context.close();
    }
  }
});
