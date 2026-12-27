import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { RegisterObservationRead } from "@barrelsgd/api-client";
import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { processEnv } from "../../../../tests/kit";
import { ORIGIN, REGISTER_REVIEWER } from "./eregister-accounts";
import { freshStorageState } from "./fresh-session";

const STACK_SCRIPT = resolve(
  process.cwd(),
  "../../../scripts/verification/e2e-api.sh"
);

/** A register write names the account its page was opened for. */
export const PAGE_ACCOUNT_HEADER = "x-page-account";
const APPROVED = /^Approved\./u;
const STATION = "/api/v1/eregister/stations/78958";

export function runRegisterStack(
  command: "reset-wis2" | "drain-wis2"
): string[] {
  const env: Record<string, string | undefined> = {
    ...processEnv,
    ENVIRONMENT: "local",
  };
  for (const name of Object.keys(env)) {
    if (name.startsWith("EREGISTER_") || name.startsWith("WIS2BOX_")) {
      // Let the stack script supply its guarded throwaway database and drop.
      env[name] = undefined;
    }
  }
  return execFileSync("bash", [STACK_SCRIPT, command], {
    encoding: "utf8",
    env: env as NodeJS.ProcessEnv,
  })
    .trim()
    .split("\n");
}

/** What the journeys key: the name of each box and its value. */
export const SYNOP_ENTRIES = [
  ["Visibility (km) (km)", "10"],
  ["Total Cloud (N)", "6"],
  ["Wind Direction ((ddd) dd)", "07"],
  ["Wind Speed ((fmfm) ff)", "14"],
  ["Air Temperature (TTT)", "271"],
  ["Wet Bulb (T'dT'd)", "0230"],
  ["Barometer as Read (Bar.)", "1013.5"],
] as const;

export async function enterSynop(page: Page): Promise<void> {
  await page.getByRole("button", { name: "New observation" }).click();
  for (const [label, value] of SYNOP_ENTRIES) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
}

/** Presses "Save and approve", and goes on when the form only has notes. */
export async function saveAndApprove(
  page: Page,
  press: (button: Locator) => Promise<void> = (button) => button.click()
): Promise<void> {
  // The station's fixed pressure amounts load after the form, and the form drops
  // a question that was opened before they arrive.
  await expect(page.getByLabel("QFE amount (hPa)")).toHaveValue("0.3");
  await press(
    page.getByRole("button", { name: "Save and approve", exact: true })
  );
  // A main hour (00, 06, 12, 18 UTC) asks for the 24 hour groups first.
  const anyway = page.getByRole("button", { name: "Approve anyway" });
  const approved = page.getByRole("status").filter({ hasText: APPROVED });
  await expect(anyway.or(approved)).toBeVisible();
  if (await anyway.isVisible()) await press(anyway);
  await expect(approved).toBeVisible();
}

/** What the register holds for the station, newest first. */
export async function registerEntries(
  context: BrowserContext
): Promise<RegisterObservationRead[]> {
  const response = await context.request.get(
    "/api/v1/eregister/observations?kind=SYNOP&station_id=78958&limit=5"
  );
  expect(response.status()).toBe(200);
  const { observations } = (await response.json()) as {
    observations: RegisterObservationRead[];
  };
  return observations;
}

/** The id of the account that is signed in, which has to be `email`. */
export async function accountId(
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

/** Reads the sending switch of the station, or sets it. */
export async function sending(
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

/** Runs `work` on an empty register with sending off, as in the trial. */
export async function withoutSending(
  browser: Browser,
  work: () => Promise<void>
): Promise<void> {
  const reviewer = await browser.newContext({
    baseURL: ORIGIN,
    storageState: await freshStorageState(
      REGISTER_REVIEWER.index,
      REGISTER_REVIEWER.account
    ),
  });
  try {
    const id = await accountId(reviewer, REGISTER_REVIEWER.account.email);
    const wasSending = await sending(reviewer, ORIGIN, id);
    runRegisterStack("reset-wis2");
    try {
      expect(await sending(reviewer, ORIGIN, id, false)).toBe(false);
      await work();
    } finally {
      try {
        runRegisterStack("reset-wis2");
      } finally {
        await sending(reviewer, ORIGIN, id, wasSending);
      }
    }
  } finally {
    await reviewer.close();
  }
}
