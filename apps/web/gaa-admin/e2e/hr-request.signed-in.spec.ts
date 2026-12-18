import type { BrowserContext } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { processEnv } from "../../../../tests/kit";
import { freshStorageState } from "./fresh-session";
import { ACCOUNTS, APPROVER_INDEX, REQUESTER_INDEX } from "./hr-accounts";
import { isJourneyStack } from "./journey-stack";

// The requester and the approver are two seeded accounts (hr-accounts.ts) signed
// in by hr.setup.ts. The leave request itself is made through the pages: the
// employee submits, the approver approves, the employee sees the outcome. The
// approved request also emails HR; that part waits for the mail catcher (#3150).

const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
const TODAY_BUTTON = /^Today,/u;
const LEAVE_REQUEST_ROW = /Leave request.*Rhea Requester/u;
const APPROVED_ROW = /Approved/u;
const NOTHING_WAITING = "Nothing awaits your approval right now.";
const MY_REQUESTS = "/api/v1/hr/leave-requests/me?organisation_id=gaa";

async function approvedCount(context: BrowserContext): Promise<number> {
  const response = await context.request.get(MY_REQUESTS);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { data: { status: string }[] };
  return body.data.filter((request) => request.status === "APPROVED").length;
}

test("an employee's leave request is approved and the employee sees it", {
  tag: "@journey-hr-request-approval",
}, async ({ browser }) => {
  test.skip(
    !(await isJourneyStack(API_URL)),
    "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh; #4342, review by 2027-01-31)."
  );
  const requester = await browser.newContext({
    storageState: await freshStorageState(
      REQUESTER_INDEX,
      ACCOUNTS[REQUESTER_INDEX]
    ),
  });
  const approver = await browser.newContext({
    storageState: await freshStorageState(
      APPROVER_INDEX,
      ACCOUNTS[APPROVER_INDEX]
    ),
  });

  try {
    // Start clean: a retry or rerun may have left a pending request. The approver
    // rejects those, so exactly one pending row is this attempt's own.
    const manager = await approver.newPage();
    await manager.goto("/hr/approvals");
    const pending = manager.getByRole("row", { name: LEAVE_REQUEST_ROW });
    await expect(
      pending.first().or(manager.getByText(NOTHING_WAITING))
    ).toBeVisible();
    for (let left = await pending.count(); left > 0; left -= 1) {
      await pending.first().getByRole("button", { name: "Reject" }).click();
      await expect(pending).toHaveCount(left - 1);
    }
    const approvedBefore = await approvedCount(requester);

    // The employee fills in the leave form and signs and submits it. The start
    // date is prefilled with today; the end date is today as well.
    const employee = await requester.newPage();
    await employee.goto("/hr/leave");
    await expect(
      employee.getByRole("heading", {
        name: "Application for Leave of Absence",
      })
    ).toBeVisible();
    await employee.getByLabel("End Date").click();
    await employee.getByRole("button", { name: TODAY_BUTTON }).click();
    await employee.getByLabel("Days Requested").fill("1");
    const submit = employee.getByRole("button", { name: "Sign & submit" });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(
      employee.getByText("Submitted copy — Reset to start a new form")
    ).toBeVisible();

    // The approver finds the request in the approvals inbox and approves it.
    await manager.goto("/hr/approvals");
    await expect(pending).toHaveCount(1);
    await pending.getByRole("button", { name: "Approve" }).click();
    await expect(pending).toHaveCount(0);

    // The employee's own list now shows the outcome.
    await employee.goto("/hr/leave");
    await expect(
      employee.getByRole("row", { name: APPROVED_ROW }).first()
    ).toBeVisible();
    expect(await approvedCount(requester)).toBe(approvedBefore + 1);
  } finally {
    await requester.close();
    await approver.close();
  }
});
