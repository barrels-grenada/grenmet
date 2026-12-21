import type { Page } from "@playwright/test";
import { newRunId } from "../kit";
import { processEnv } from "../kit/env";
import { expectNoPageErrors, expectUrl } from "./signed-in-safe";
import {
  appUrl,
  expect,
  host,
  IS_LOCAL_TARGET,
  signInWithPassword,
  test,
  watchPageErrors,
} from "./staging";

const AUTH_HOST = appUrl("auth", { loose: true });
const CAP_HOST = appUrl("cap", { loose: true });
const ALERT_PAGE = /\/desk\/alerts\/[0-9a-f-]{36}$/u;
const NEW_PAGE = /\/desk\/new$/u;
const NEW_WARNING = /^new warning$/iu;
const EXERCISE_NOTICE = /status: exercise\. this is not a live warning/iu;
const ERROR_BOUNDARY = /something went wrong/iu;
const HEADLINE_PREFIX = "E2E exercise";
const HOURS = 3_600_000;
const GRENADA = [
  [-61.8, 12.0],
  [-61.7, 12.2],
  [-61.6, 12.1],
  [-61.8, 12.0],
];

/**
 * The staging warning cycle (#4566, Sprint 4 goal): a forecaster drafts a
 * warning, approves it, publishes it and cancels it on the warning desk.
 *
 * Safe for a shared staging:
 * - the status is Exercise and the spec refuses to publish anything else. A
 *   published Exercise sends nothing outward: the dispatcher skips every
 *   channel job unless the message is Public and Actual (dispatch.py), and
 *   emails, duty notifications and integration events are Actual only
 *   (notifications.py, events.py). Public feeds and the public alert pages
 *   carry Actual only too (public_queries.py, #4299), so the spec asserts the
 *   Exercise is NOT on the public hub;
 * - the headline starts with "E2E exercise" and a run id, so a stray one is
 *   easy to find;
 * - the warning is cancelled in a finally block, even when a step fails.
 *
 * Skipped, with a reason, until STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are
 * set (the release gate fails instead, STAGING_REQUIRE_ACCOUNT=1) and when the
 * account holds no CAP desk roles (it needs cap.alert.create, .submit,
 * .approve, .publish and .cancel, for example cap-author, cap-approver and
 * cap-publisher). Output safety: signed-in-safe.ts; only counts and booleans
 * are asserted, never the headline or the identifier.
 */

interface Outcome {
  id: string;
  ok: boolean;
  status: number;
}

/** A same-origin call through the desk's own proxy, made by the page so the Access headers and the session apply. */
function deskCall(
  page: Page,
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<Outcome & { exercise: boolean }> {
  return page.evaluate(
    async ({ method: verb, path: url, body: payload }) => {
      const response = await fetch(`/desk/api/v1${url}`, {
        method: verb,
        headers: payload ? { "content-type": "application/json" } : {},
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const json = (await response.json().catch(() => ({}))) as {
        id?: string;
        status?: string;
      };
      return {
        id: json.id ?? "",
        ok: response.ok,
        status: response.status,
        exercise: json.status === "Exercise",
      };
    },
    { method, path, body }
  );
}

test.describe("CAP desk, warning cycle", {
  tag: "@journey-cap-warning-cycle",
}, () => {
  test("an Exercise warning is drafted, approved, published and cancelled", async ({
    page,
    account,
    requireAccount,
    stagingDomain,
  }) => {
    if (!account && requireAccount) {
      throw new Error(
        "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are required in this run"
      );
    }
    test.skip(
      !account,
      "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set (#4343, review by 2027-01-31)"
    );
    test.skip(
      IS_LOCAL_TARGET,
      "Only staging starts a new warning as Exercise; the local stack starts it as Actual"
    );
    if (!account) return;
    const errors = watchPageErrors(page);
    const headline = `${HEADLINE_PREFIX} ${newRunId(processEnv)}`;
    const deskUrl = host(stagingDomain, "cap", "/desk");
    let alertId = "";
    let cancelled = false;

    await page.goto(deskUrl);
    await expectUrl(page, AUTH_HOST);
    await signInWithPassword(page, account);
    await expectUrl(page, CAP_HOST, { timeout: 30_000 });
    await page.goto(deskUrl);

    // An account without the CAP roles sees no way to start a warning.
    const newLink = page.getByRole("link", { name: NEW_WARNING }).first();
    const canDraft = await newLink
      .waitFor({ state: "visible", timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    test.skip(
      !canDraft,
      "The staging e2e account holds no CAP desk roles (cap-author, cap-approver, cap-publisher)"
    );

    try {
      // Draft: a new warning on staging starts as Exercise.
      await newLink.click();
      await expectUrl(page, NEW_PAGE);
      await expect(page.getByText(EXERCISE_NOTICE)).toBeVisible();

      const now = Date.now();
      const created = await deskCall(page, "POST", "/cap/alerts", {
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
            description:
              "Exercise only. Automated staging check. Take no action.",
            instruction: "No action is needed. This is an exercise.",
            areas: [
              { kind: "POLYGON", area_desc: "Grenada", polygons: [GRENADA] },
            ],
          },
        ],
      });
      alertId = created.id;
      expect(created.status, "the draft was not created").toBe(201);
      expect(created.exercise, "the draft is not an Exercise").toBe(true);

      // Hard stop: never publish anything that is not an Exercise.
      const saved = await deskCall(page, "GET", `/cap/alerts/${alertId}`);
      expect(saved.exercise, "refusing to publish a non-Exercise").toBe(true);

      await page.goto(`${deskUrl}/alerts/${alertId}`);
      await expectUrl(page, ALERT_PAGE);
      await expect(
        page.getByRole("heading", { level: 1, name: headline })
      ).toBeVisible();

      // Request review, approve (self-approval, so a review stays pending),
      // then publish.
      await reviewedStep(page, "Request review", "Review requested.");
      await reviewedStep(page, "Approve", "Approved.");
      await reviewedStep(page, "Publish", "Published.", "Publish now");

      // Exercise is withheld from the public alerts (Actual only).
      await page.goto(host(stagingDomain, "cap", "/"));
      await expect(page.getByRole("main")).toBeVisible();
      await expect(page.getByText(headline)).toHaveCount(0);

      // Cancel from the desk: a reason, then the confirmation.
      await page.goto(`${deskUrl}/alerts/${alertId}`);
      await expect(
        page.getByRole("button", { name: "Cancel alert" })
      ).toBeDisabled();
      await page.getByLabel("Cancellation reason").fill("Exercise ended");
      await page.getByRole("button", { name: "Cancel alert" }).click();
      await page.getByRole("button", { name: "Confirm cancellation" }).click();
      await expect(
        page.getByText("Cancelled. A public CAP Cancel message", {
          exact: false,
        })
      ).toBeVisible();
      cancelled = true;
      expectNoPageErrors(errors);
    } finally {
      // Always withdraw the warning, even after a failed step; a draft that was never published answers 409 or 422, which is fine.
      if (alertId && !cancelled) {
        await page.goto(deskUrl);
        const outcome = await deskCall(
          page,
          "POST",
          `/cap/alerts/${alertId}/cancel`,
          { note: "End-to-end staging cleanup" }
        );
        expect(
          outcome.ok || outcome.status === 409 || outcome.status === 422,
          "the exercise warning could not be cancelled"
        ).toBe(true);
      }
    }
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
  });
});

/** Validate, tick the review box, press the step's button, then wait for its message. */
async function reviewedStep(
  page: Page,
  button: string,
  message: string,
  confirm?: string
): Promise<void> {
  await page.getByRole("button", { name: "Validate", exact: true }).click();
  await expect(page.getByText("Validation passed.")).toBeVisible();
  await page
    .getByLabel("I have reviewed this saved alert and its validation results.")
    .check();
  await page.getByRole("button", { name: button, exact: true }).click();
  if (confirm) {
    await page.getByRole("button", { name: confirm }).click();
  }
  await expect(page.getByText(message, { exact: true })).toBeVisible();
}
