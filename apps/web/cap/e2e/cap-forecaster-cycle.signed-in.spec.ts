import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { newRunId, processEnv, signInViaApi } from "../../../../tests/kit";
import { CAP_ORIGIN, FORECASTER, forecasterContext } from "./desk-session";

// The Sprint 4 warning cycle as a forecaster (#4566, #918): draft, request
// review, approve, publish and cancel an Exercise on the warning desk, signed
// in as an account that is NOT a superuser and holds only the cap-author,
// cap-approver and cap-publisher roles (seeded by scripts/seed_e2e_cap.py). The
// superuser journey (cap-publish) cannot catch a permission regression; this
// one fails if a step needs a key those three roles do not carry. Local
// privileged-MFA enforcement is off, so the two-step check stays on staging
// (tests/staging/cap-warning-cycle.signed-in.spec.ts). Runs only on the
// browser-journeys stack.

const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
const API_ORIGIN = API_URL.replace(/\/api\/v1\/?$/u, "");
const HEADLINE_PREFIX = "E2E forecaster exercise";
const HOURS = 3_600_000;
const GRENADA = [
  [-61.8, 12.0],
  [-61.7, 12.2],
  [-61.6, 12.1],
  [-61.8, 12.0],
];

interface Created {
  id: string;
  identifier: string;
  status: string;
}

async function cancel(
  context: BrowserContext,
  alertId: string,
  note: string
): Promise<number> {
  const response = await context.request.post(
    `/desk/api/v1/cap/alerts/${alertId}/cancel`,
    // The proxy refuses a change that does not come from its own origin.
    { data: { note }, headers: { origin: CAP_ORIGIN } }
  );
  return response.status();
}

/**
 * One button and its dialog; the check has run by itself. A step inside the service
 * has a tick, publishing practice has none.
 */
async function step(
  page: Page,
  button: string,
  confirm: string,
  message: string,
  tick: boolean
): Promise<void> {
  await expect(page.getByText("Validation passed.")).toBeVisible();
  await page.getByRole("button", { name: button, exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("checkbox")).toHaveCount(tick ? 1 : 0);
  if (tick) await dialog.getByLabel("I have checked this warning").check();
  await dialog.getByRole("button", { name: confirm, exact: true }).click();
  await expect(page.getByText(message, { exact: true })).toBeVisible();
}

test("a forecaster with only the CAP roles runs a whole Exercise warning cycle", {
  tag: ["@journey-cap-forecaster-cycle", "@smoke"],
}, async ({ browser, request }) => {
  const context = await forecasterContext(browser);
  test.skip(!context, "Not the browser-journeys API (fails in CI, #4342).");
  if (!context) return;
  const headline = `${HEADLINE_PREFIX} ${newRunId(processEnv)}`;
  let alertId: string | null = null;
  let cancelled = false;
  try {
    // The account under test must be a plain staff account, never a superuser.
    const session = await signInViaApi(API_URL, FORECASTER);
    const exchange = await request.post(
      `${API_URL}/auth/sessions/access-token`,
      { data: { session_token: session.sessionToken } }
    );
    expect(exchange.ok()).toBe(true);
    const { user } = (await exchange.json()) as {
      user: { is_superuser: boolean };
    };
    expect(user.is_superuser, "the forecaster must not be a superuser").toBe(
      false
    );

    const now = Date.now();
    const created = await context.request.post("/desk/api/v1/cap/alerts", {
      headers: { origin: CAP_ORIGIN },
      data: {
        sender: "cap@example.com",
        sent: new Date(now - 60_000).toISOString(),
        status: "Exercise",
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
            expires: new Date(now + 3 * HOURS).toISOString(),
            headline,
            description: "Exercise only. Automated check. Take no action.",
            instruction: "No action is needed. This is an exercise.",
            areas: [
              { kind: "POLYGON", area_desc: "Grenada", polygons: [GRENADA] },
            ],
          },
        ],
      },
    });
    expect(created.status(), "the forecaster drafts a warning").toBe(201);
    const draft = (await created.json()) as Created;
    alertId = draft.id;
    // Hard stop: never publish anything that is not an Exercise.
    expect(draft.status).toBe("Exercise");

    const desk = await context.newPage();
    const errors: string[] = [];
    desk.on("pageerror", (error) => errors.push(error.message));
    await desk.goto(`/desk/alerts/${draft.id}`);
    await expect(
      desk.getByRole("heading", { level: 1, name: headline })
    ).toBeVisible();

    // Ask for review first, then go on from "Awaiting approval": the main
    // button takes the two steps that are left. The one-button road from a
    // draft is in cap-publish.signed-in.spec.ts.
    await step(
      desk,
      "Request review",
      "Send for review",
      "Review requested.",
      true
    );
    await expect(desk.getByText("Awaiting approval.")).toBeVisible();
    await step(
      desk,
      "Approve and publish",
      "Publish practice warning",
      "Published.",
      false
    );
    await expect(
      desk.getByText("Self-approved — review pending").first()
    ).toBeVisible();
    const delivery = desk.getByRole("region", { name: "Delivery by channel" });
    await expect(
      delivery.getByText("On the website, marked as a drill")
    ).toBeVisible();
    for (const channel of [
      "Email",
      "Browser push",
      "Webhooks",
      "Social image",
    ]) {
      const row = delivery.getByRole("row").filter({
        has: desk.getByRole("rowheader", { name: channel, exact: true }),
      });
      await expect(
        row.getByRole("cell", { name: "Not sent", exact: true })
      ).toBeVisible();
    }

    // The public feed carries Actual only, so a published Exercise is not in it.
    const feed = await request.get(`${API_ORIGIN}/api/cap/latest-active`);
    expect(feed.ok()).toBe(true);
    const listed = ((await feed.json()) as { data: { id: string }[] }).data;
    expect(listed.filter((alert) => alert.id === draft.id)).toHaveLength(0);

    // Cancel: a reason is needed, then a confirmation.
    await desk.reload();
    await expect(
      desk.getByRole("button", { name: "Cancel alert" })
    ).toBeDisabled();
    await desk.getByLabel("Cancellation reason").fill("Exercise ended");
    await desk.getByRole("button", { name: "Cancel alert" }).click();
    await desk.getByRole("button", { name: "Confirm cancellation" }).click();
    await expect(
      desk.getByText(
        "Cancelled. A CAP Cancel message was issued for this alert. It does not go to the public.",
        { exact: true }
      )
    ).toBeVisible();
    cancelled = true;

    // On a phone the fixed tab bar used to cover the final action (#4749).
    // Scroll as far as possible and check the entire button, not just its centre.
    await desk.setViewportSize({ width: 375, height: 667 });
    const tabs = desk.getByRole("navigation", { name: "Main", exact: true });
    const duplicate = desk.getByRole("button", { name: "Duplicate as draft" });
    await expect(tabs).toBeVisible();
    await expect(async () => {
      await duplicate.evaluate((button) =>
        button.scrollIntoView({ block: "start", behavior: "instant" })
      );
      const bottom = await duplicate.evaluate(
        (button) => button.getBoundingClientRect().bottom
      );
      const top = await tabs.evaluate((bar) => bar.getBoundingClientRect().top);
      expect(bottom).toBeLessThanOrEqual(top);
    }).toPass({ timeout: 5000 });
    await duplicate.click({ trial: true });

    await expect(desk.getByText("Cancelled by", { exact: true })).toBeVisible();
    await desk.getByRole("definition").getByRole("link").click();
    await expect(
      desk.getByText("Exercise · Cancel · Public", { exact: true })
    ).toBeVisible();
    await expect(
      desk.getByText("Exercise ended", { exact: true })
    ).toBeVisible();
    await expect(desk.getByText("Replaces", { exact: true })).toBeVisible();
    await expect(
      desk
        .getByRole("definition")
        .and(desk.getByText(draft.identifier, { exact: true }))
    ).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    // A failed step must not leave a published Exercise behind.
    try {
      if (alertId && !cancelled) {
        // Report, never throw: an expect here would hide the step's own error.
        const status = await cancel(context, alertId, "End-to-end cleanup");
        if (![200, 409, 422].includes(status)) {
          test.info().annotations.push({
            type: "cleanup",
            description: `Cancel of ${alertId} returned ${status}`,
          });
        }
      }
    } finally {
      await context.close();
    }
  }
});
