import { readFile } from "node:fs/promises";
import type { RegisterObservationRead } from "@barrelsgd/api-client";
import type { BrowserContext } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { processEnv } from "../../../../tests/kit";
import { isLoopbackApi } from "../../../../tests/kit/accounts";
import {
  ORIGIN,
  REGISTER_OBSERVER,
  REGISTER_REVIEWER,
} from "./eregister-accounts";
import { enterSynop, runRegisterStack } from "./eregister-journey";
import { API_URL, freshStorageState } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

/** A register write names the account its page was opened for. */
const PAGE_ACCOUNT_HEADER = "x-page-account";
const REGISTER = "/api/v1/eregister";
const STATION = `${REGISTER}/stations/78958`;
const OBSERVATIONS = `${REGISTER}/observations`;
const HOURLY = "/wxproducts/hourly";
const APPROVED = /^Approved\./u;
const DIFFERENT_OBSERVER = /a different person from the observer/iu;
const GRENADA_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Grenada",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

async function accountId(
  context: BrowserContext,
  email: string
): Promise<string> {
  const response = await context.request.get("/api/v1/auth/users/me");
  expect(response.status()).toBe(200);
  const user = (await response.json()) as {
    id: string;
    email: string;
    is_superuser: boolean;
  };
  expect(user.email).toBe(email);
  expect(user.is_superuser).toBe(false);
  return user.id;
}

async function sending(
  context: BrowserContext,
  origin: string,
  account: string,
  enabled?: boolean
): Promise<boolean> {
  const response =
    enabled === undefined
      ? await context.request.get(`${STATION}/settings`)
      : await context.request.put(`${STATION}/sending`, {
          headers: { origin, [PAGE_ACCOUNT_HEADER]: account },
          data: { enabled },
        });
  expect(response.status()).toBe(200);
  const settings = (await response.json()) as { sends_enabled: boolean };
  return settings.sends_enabled;
}

async function expectNoSends(context: BrowserContext, record: string) {
  const response = await context.request.get(`${record}/sends`);
  expect(response.status()).toBe(200);
  const { sends } = (await response.json()) as { sends: unknown[] };
  expect(sends).toEqual([]);
}

test("two staff accounts record, review and export without sending", {
  tag: ["@journey-eregister-record-only", "@smoke"],
}, async ({ browser, baseURL }) => {
  const origin = new URL(baseURL ?? ORIGIN).origin;
  const upstream =
    processEnv.AUTH_API_URL || processEnv.NEXT_PUBLIC_API_URL || API_URL;
  if (![origin, API_URL, upstream].every(isLoopbackApi)) {
    throw new Error(
      "The record-only journey requires local GMS Admin and API URLs."
    );
  }
  test.skip(
    !(await isJourneyStack(API_URL)),
    "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh; fails in CI, #4342)."
  );
  const observer = await browser.newContext({
    storageState: await freshStorageState(
      REGISTER_OBSERVER.index,
      REGISTER_OBSERVER.account
    ),
  });
  const reviewer = await browser.newContext({
    storageState: await freshStorageState(
      REGISTER_REVIEWER.index,
      REGISTER_REVIEWER.account
    ),
  });

  let wasSending: boolean | undefined;
  let reviewerAccount = "";
  try {
    const [observerId, reviewerId] = await Promise.all([
      accountId(observer, REGISTER_OBSERVER.account.email),
      accountId(reviewer, REGISTER_REVIEWER.account.email),
    ]);
    expect(observerId).not.toBe(reviewerId);
    reviewerAccount = reviewerId;
    wasSending = await sending(reviewer, origin, reviewerId);
    runRegisterStack("reset-wis2");
    if (wasSending) {
      expect(await sending(reviewer, origin, reviewerId, false)).toBe(false);
    }

    const entry = await observer.newPage();
    await entry.goto(HOURLY);
    await expect(entry.getByTestId("sends-off-banner")).toBeVisible();
    await enterSynop(entry);
    const response = entry.waitForResponse(
      (item) =>
        item.request().method() === "POST" &&
        new URL(item.url()).pathname.startsWith(`${OBSERVATIONS}/`) &&
        new URL(item.url()).pathname.endsWith("/accept")
    );
    await entry
      .getByRole("button", { name: "Save and approve", exact: true })
      .click();
    const confirm = entry.getByRole("button", { name: "Approve anyway" });
    await expect(
      confirm.or(entry.getByRole("status").filter({ hasText: APPROVED }))
    ).toBeVisible();
    if (await confirm.isVisible()) {
      await confirm.click();
    }
    const approved = await response;
    expect(approved.status()).toBe(200);
    const record = (await approved.json()) as RegisterObservationRead;
    expect(record).toMatchObject({
      actor_id: observerId,
      qc_by: observerId,
      state: "accepted",
      station_id: "78958",
    });
    const recordPath = `${OBSERVATIONS}/${record.id}`;
    await expectNoSends(observer, recordPath);
    const selfReview = await observer.request.post(`${recordPath}/review`, {
      headers: { origin, [PAGE_ACCOUNT_HEADER]: observerId },
      data: { outcome: "reviewed", updated_at: record.updated_at },
    });
    expect(selfReview.status()).toBe(403);
    expect(await selfReview.text()).toMatch(DIFFERENT_OBSERVER);

    const day = GRENADA_DAY.format(new Date(record.observed_at));
    const review = await reviewer.newPage();
    await review.goto(`${HOURLY}/month?month=${day.slice(0, 7)}&day=${day}`);
    await review.getByLabel("Note (optional)").fill("Synthetic trial review");
    await review.getByRole("button", { name: "Review this day" }).click();
    await expect(review.getByText("1 record marked reviewed.")).toBeVisible();
    const listed = await reviewer.request.get(
      `${OBSERVATIONS}?kind=SYNOP&station_id=78958&limit=5`
    );
    expect(listed.status()).toBe(200);
    const { observations } = (await listed.json()) as {
      observations: RegisterObservationRead[];
    };
    const reviewed = observations.find((row) => row.id === record.id);
    expect(reviewed).toMatchObject({
      reviewed_by: reviewerId,
      review_outcome: "reviewed",
      state: "accepted",
    });

    for (const method of ["publish", "email"]) {
      const denied = await observer.request.post(`${recordPath}/${method}`, {
        headers: { origin, [PAGE_ACCOUNT_HEADER]: observerId },
        data: {},
      });
      expect(denied.status()).toBe(403);
      const refusal = await reviewer.request.post(`${recordPath}/${method}`, {
        headers: { origin, [PAGE_ACCOUNT_HEADER]: reviewerId },
        data: {},
      });
      expect(refusal.status()).toBe(409);
      expect(await refusal.text()).toContain("Sending is switched off");
    }
    await expectNoSends(reviewer, recordPath);

    await review.goto(HOURLY);
    const exports = review.getByRole("region", {
      name: "Export register observations",
    });
    const utcDay = new Date(record.observed_at).toISOString().slice(0, 10);
    await exports.getByLabel("First date").fill(utcDay);
    await exports.getByLabel("Last date").fill(utcDay);
    await exports.getByLabel("Format").selectOption("json");
    const [download] = await Promise.all([
      review.waitForEvent("download"),
      exports.getByRole("button", { name: "Download" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(
      `wx-register-${utcDay}-to-${utcDay}.json`
    );
    const rows = JSON.parse(await readFile(await download.path(), "utf8")) as {
      id: string;
      observed_at: string;
      reviewed_at: string;
    }[];
    const row = rows.find((item) => item.id === record.id);
    expect(row).toMatchObject({
      station_id: "78958",
      kind: "SYNOP",
      state: "accepted",
    });
    expect(row?.reviewed_at).toEqual(expect.any(String));
    expect(Date.parse(row?.observed_at ?? "")).toBe(
      Date.parse(record.observed_at)
    );
    // The JSON download keeps fractional seconds, while API reads use UTC seconds.
    const exportedReviewTime = Date.parse(row?.reviewed_at ?? "");
    expect(Number.isFinite(exportedReviewTime)).toBe(true);
    expect(Math.floor(exportedReviewTime / 1000) * 1000).toBe(
      Date.parse(reviewed?.reviewed_at ?? "")
    );
  } finally {
    try {
      if (wasSending !== undefined) {
        runRegisterStack("reset-wis2");
        if (wasSending) {
          expect(await sending(reviewer, origin, reviewerAccount, true)).toBe(
            true
          );
        }
      }
    } finally {
      await Promise.all([observer.close(), reviewer.close()]);
    }
  }
});
