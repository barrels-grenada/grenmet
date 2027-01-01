import type { BrowserContext, Page } from "@playwright/test";
import { newRunId } from "../kit";
import { processEnv } from "../kit/env";
import {
  APPROVE_AND_PUBLISH_BUTTON,
  BOARD_HEADING,
  CANCEL_ALERT_BUTTON,
  CANCEL_REASON,
  CANCELLED_MESSAGE,
  CONFIRM_CANCEL_BUTTON,
  CONFIRM_PUBLISH_BUTTON,
  DESK_ERROR,
  EXERCISE_NOTICE,
  NEW_WARNING,
  PRACTICE_NOTICE,
  PUBLISHED_MESSAGE,
  REVIEW_PENDING,
  VALIDATION_PASSED,
} from "./app-words";
import { expectNoPageErrors, expectUrl } from "./signed-in-safe";
import {
  appUrl,
  expect,
  host,
  IS_LOCAL_TARGET,
  installStagingAccess,
  signInWithPassword,
  test,
  watchPageErrors,
} from "./staging";

const AUTH_HOST = appUrl("auth", { loose: true });
const CAP_HOST = appUrl("cap", { loose: true });
const ALERT_PAGE = /\/desk\/alerts\/[0-9a-f-]{36}$/u;
const NEW_PAGE = /\/desk\/new$/u;
const HEADLINE_PREFIX = "E2E exercise";
const HOURS = 3_600_000;
/** Sign-in, the desk steps, two page loads and the cancel: well over the 60 s default. */
const JOURNEY_TIMEOUT_MS = 240_000;
const CLEANUP_TIMEOUT_MS = 90_000;
/** How long the clean-up keeps reading a warning that is not published yet. */
const SETTLE_MS = 20_000;
const SETTLE_STEP_MS = 2000;
const FINAL_STATES = new Set(["PUBLISHED", "CANCELLED", "EXPIRED"]);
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
 *   (notifications.py, events.py);
 * - which public surfaces show an Exercise: the CAP public alert hub, the
 *   feeds (RSS, XML, latest-active) and the CAP alert pages carry Actual only
 *   (public_queries.py, #4299), so the spec asserts it is NOT on the CAP hub.
 *   `/api/cap/warnings` returns labelled Exercises by contract
 *   (src/cap/AGENTS.md) and apps/web/gms/src/lib/cap.ts shows them, marked as
 *   an exercise, on the GMS weather site on staging while it is published;
 * - the headline starts with "E2E exercise" and a run id, so a stray one is
 *   easy to find;
 * - the alert id is recorded as soon as the draft exists, and an afterEach
 *   hook closes the page, reads the warning for some seconds and cancels it
 *   from a fresh browser context, so a failed step, a test timeout or a slow
 *   last call still withdraws it. A cancel that
 *   fails for a published alert fails the test.
 *
 * Skipped, with a reason, until STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are
 * set and when the account can read the board but not start a warning (it
 * needs cap.alert.create, .submit, .approve, .publish and .cancel, for example
 * cap-author, cap-approver and cap-publisher). Under STAGING_REQUIRE_ACCOUNT=1
 * both fail instead. Output safety: signed-in-safe.ts; only counts and
 * booleans are asserted, never the headline or the identifier.
 */

/** What cleanup needs, kept in memory only (never written to disk). */
const run: {
  alertId: string;
  session: Awaited<ReturnType<BrowserContext["storageState"]>> | undefined;
} = { alertId: "", session: undefined };

interface Outcome {
  id: string;
  ok: boolean;
  status: number;
}

/** A same-origin call through the desk's own proxy, made by the page so the Access cookie and the session apply. */
function deskCall(
  page: Page,
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<Outcome & { exercise: boolean; state: string }> {
  return page.evaluate(
    async ({ method: verb, path: url, body: payload }) => {
      const { account } =
        document.querySelector<HTMLElement>("[data-account]")?.dataset ?? {};
      const response = await fetch(`/desk/api/v1${url}`, {
        method: verb,
        headers: {
          ...(payload && { "content-type": "application/json" }),
          ...(account && { "x-page-account": account }),
        },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const json = (await response.json().catch(() => ({}))) as {
        id?: string;
        status?: string;
        lifecycle_state?: string;
      };
      return {
        id: json.id ?? "",
        ok: response.ok,
        status: response.status,
        exercise: json.status === "Exercise",
        state: json.lifecycle_state ?? "",
      };
    },
    { method, path, body }
  );
}

/**
 * Where the warning stands once no call from the closed page can still be
 * running: a call that had already left may publish some seconds later, so an
 * unpublished answer is read again until the time is up. The poll only waits: a
 * read that fails there is tried again. The answer is the read after it, made
 * once more when it fails. Empty when the warning could not be read: that never
 * passes as a draft, and the caller cancels.
 */
async function settledState(page: Page, alertId: string): Promise<string> {
  const read = () => deskCall(page, "GET", `/cap/alerts/${alertId}`);
  await expect
    .poll(
      () =>
        read().then(
          ({ state }) => FINAL_STATES.has(state),
          () => false
        ),
      { intervals: [SETTLE_STEP_MS], timeout: SETTLE_MS }
    )
    .toBe(true)
    // Not final when the time is up: the read below decides.
    .catch(() => undefined);
  const stateNow = () =>
    read().then(
      ({ ok, state }) => (ok ? state : ""),
      () => ""
    );
  return (await stateNow()) || (await stateNow());
}

test.describe("CAP desk, warning cycle", {
  tag: "@journey-cap-warning-cycle",
}, () => {
  test.afterEach(
    async ({ browser, cloudflareAccess, page: journeyPage, stagingDomain }) => {
      // Closed first: "Approve and publish" makes its calls from the page, so an
      // open page could still publish after the check below. A close that fails
      // must not skip the cancel.
      await journeyPage.close().catch(() => undefined);
      const { alertId, session } = run;
      run.alertId = "";
      run.session = undefined;
      if (!(alertId && session)) return;
      test.setTimeout(CLEANUP_TIMEOUT_MS);
      // A fresh context: the test's page is closed.
      const context = await browser.newContext({ storageState: session });
      try {
        await installStagingAccess(context, {
          credentials: cloudflareAccess,
          domain: stagingDomain,
        });
        const page = await context.newPage();
        await page.goto(host(stagingDomain, "cap", "/desk"));
        const state = await settledState(page, alertId);
        // A draft that never reached publication needs no cancel and is harmless.
        // A warning that could not be read may be public, so it is cancelled too.
        if (state && state !== "PUBLISHED") return;
        const outcome = await deskCall(
          page,
          "POST",
          `/cap/alerts/${alertId}/cancel`,
          {
            note: "End-to-end staging cleanup",
          }
        );
        expect(
          outcome.ok,
          "an exercise warning that may be public could not be cancelled"
        ).toBe(true);
      } finally {
        await context.close();
      }
    }
  );

  test("an Exercise warning is drafted, approved, published and cancelled", async ({
    page,
    account,
    context,
    requireAccount,
    stagingDomain,
  }) => {
    test.setTimeout(JOURNEY_TIMEOUT_MS);
    run.alertId = "";
    const localExercise =
      IS_LOCAL_TARGET &&
      processEnv.STAGING_LOCAL_DESK_STARTS_AS_EXERCISE === "1";
    test.skip(
      IS_LOCAL_TARGET && !localExercise,
      "Run scripts/testing/staging-local.sh to start the desk in Exercise mode"
    );
    if (localExercise && !account) {
      throw new Error(
        "The local warning journey needs the seeded test account"
      );
    }
    if (!account && requireAccount) {
      throw new Error(
        "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are required in this run"
      );
    }
    test.skip(
      !account,
      "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set (#4343, review by 2027-01-31)"
    );
    if (!account) return;
    const errors = watchPageErrors(page);
    const headline = `${HEADLINE_PREFIX} ${newRunId(processEnv)}`;
    const deskUrl = host(stagingDomain, "cap", "/desk");
    let alertId = "";

    await page.goto(deskUrl);
    await expectUrl(page, AUTH_HOST);
    await signInWithPassword(page, account);
    await expectUrl(page, CAP_HOST, { timeout: 30_000 });
    run.session = await context.storageState();
    await page.goto(deskUrl);

    // The desk must have loaded before "no roles" can be decided: a broken
    // page or a renamed link fails here, it does not skip.
    await expect(
      page.getByRole("heading", { level: 1, name: BOARD_HEADING })
    ).toBeVisible();
    await expect(page.getByText(DESK_ERROR)).toHaveCount(0);
    const newLink = page.getByRole("link", { name: NEW_WARNING }).first();
    const canDraft = await newLink
      .waitFor({ state: "visible", timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (!canDraft && (requireAccount || IS_LOCAL_TARGET)) {
      throw new Error(
        "The test account cannot start a warning (needs cap-author, cap-approver, cap-publisher)"
      );
    }
    test.skip(
      !canDraft,
      "The staging e2e account can read the board but cannot start a warning (cap-author, cap-approver, cap-publisher)"
    );

    {
      // Check the desk's default before creating the Exercise draft.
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
            parameters: [
              { value_name: "GMS:product", value: "Warning" },
              { value_name: "awareness_level", value: "3; orange; Severe" },
            ],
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
      run.alertId = created.id;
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

      // One button for request review, approve and publish. The approval is the
      // author's own, so a colleague's review stays pending.
      await approveAndPublish(page);
      await expect(page.getByText(REVIEW_PENDING).first()).toBeVisible();

      // Exercise is withheld from the public alerts (Actual only).
      await page.goto(host(stagingDomain, "cap", "/"));
      await expect(page.getByRole("main")).toBeVisible();
      await expect(page.getByText(headline)).toHaveCount(0);

      // Cancel from the desk: a reason, then the confirmation.
      await page.goto(`${deskUrl}/alerts/${alertId}`);
      await expect(
        page.getByRole("button", { name: CANCEL_ALERT_BUTTON })
      ).toBeDisabled();
      await page.getByLabel(CANCEL_REASON).fill("Exercise ended");
      await page.getByRole("button", { name: CANCEL_ALERT_BUTTON }).click();
      await page.getByRole("button", { name: CONFIRM_CANCEL_BUTTON }).click();
      await expect(
        page.getByText(CANCELLED_MESSAGE, {
          exact: false,
        })
      ).toBeVisible();
      expectNoPageErrors(errors);
    }
    await expect(page.getByText(DESK_ERROR)).toHaveCount(0);
  });
});

/**
 * Publish as the author does: the check runs by itself, then two buttons take the
 * draft through review, approval and publishing. Practice has no tick.
 * The button stays off until the check has passed. This journey and the desk
 * page it reads reach staging together, in one pull request: it does not know
 * the older page with its Validate button.
 */
async function approveAndPublish(page: Page): Promise<void> {
  await expect(page.getByText(VALIDATION_PASSED)).toBeVisible();
  await page
    .getByRole("button", { name: APPROVE_AND_PUBLISH_BUTTON, exact: true })
    .click();
  const dialog = page.getByRole("alertdialog");
  // Hard stop: the dialog itself must say this is a drill.
  await expect(dialog.getByText(PRACTICE_NOTICE)).toBeVisible();
  await dialog.getByRole("button", { name: CONFIRM_PUBLISH_BUTTON }).click();
  // One press makes a read and three calls, the last of which publishes.
  await expect(page.getByText(PUBLISHED_MESSAGE, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
}
