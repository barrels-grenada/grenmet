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

/**
 * The generated API, sending with the cookies of the pages in `context`.
 * Playwright loads this file as CommonJS and the package is ESM only, so it is
 * imported here and not at the top.
 */
async function apiOf(context: BrowserContext) {
  const api = await import("@barrelsgd/api-client");
  const client = api.createFetch({
    transport: async ({ headers, method, url }) => {
      const answer = await context.request.fetch(url, { headers, method });
      return new Response(await answer.text(), {
        headers: { "content-type": answer.headers()["content-type"] ?? "" },
        status: answer.status(),
      });
    },
    baseURL: ORIGIN,
  });
  return { api, client };
}

/** What the register holds for the station, newest first. */
export async function registerEntries(
  context: BrowserContext
): Promise<RegisterObservationRead[]> {
  const { api, client } = await apiOf(context);
  const { data } = await api.eregisterListRegisterObservations({
    client,
    query: { kind: "SYNOP", limit: 5, station_id: "78958" },
  });
  return data.observations;
}

/** The id of the account that is signed in, which has to be `email`. */
export async function accountId(
  context: BrowserContext,
  email: string
): Promise<string> {
  const { api, client } = await apiOf(context);
  const { data: user } = await api.authGetUserMe({ client });
  expect(user.email).toBe(email);
  expect(user.is_superuser).toBe(false);
  return user.id;
}

interface StationSending {
  send_from?: string | null;
  sends_enabled: boolean;
}

/** Reads the sending switch of the station, or sets it. */
export async function sending(
  context: BrowserContext,
  origin: string,
  account: string,
  enabled?: boolean
): Promise<boolean> {
  let response = await context.request.get(`${STATION}/settings`);
  expect(response.status()).toBe(200);
  let settings = (await response.json()) as StationSending;
  if (enabled !== undefined) {
    // Switching on needs a first hour: give an old one to a station without it.
    const first =
      enabled && !settings.send_from
        ? { send_from: "2020-01-01T00:00:00Z" }
        : {};
    response = await context.request.put(`${STATION}/sending`, {
      headers: { origin, [PAGE_ACCOUNT_HEADER]: account },
      data: { enabled, ...first },
    });
    expect(response.status()).toBe(200);
    settings = (await response.json()) as StationSending;
  }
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
