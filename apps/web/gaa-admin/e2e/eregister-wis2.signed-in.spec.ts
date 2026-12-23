import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { accountPool, processEnv } from "../../../../tests/kit";
import { REGISTER_ACCOUNT_INDEX } from "./eregister-accounts";
import { freshStorageState } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// An observer keys a SYNOP for station 78958 in the eRegister (gaa-admin
// /wxproducts/hourly) and approves it. Approval queues the WIS2 file; the worker
// then moves it to wis2box. The journeys stack has no wis2box, and its worker
// leaves that one job out (scripts/e2e_worker.py, #4632), so nothing moves the file
// until this journey runs the transfer through scripts/verification/e2e-api.sh
// (scripts/e2e_wis2.py). The "broker" is a drop directory that records what would
// have gone to wis2box (WIS2BOX_INCOMING_DIR). Nothing is ever published to
// a real wis2box or MQTT broker. The journey reads the file that landed there and
// asserts the topic, the station and the keyed values, not only that a page loads.

const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
const STACK_SCRIPT = resolve(
  process.cwd(),
  "../../../scripts/verification/e2e-api.sh"
);
const DROP_NAME = "barrels-e2e-wis2-incoming";
const TOPIC =
  "origin/a/wis2/gd-metservice/data/core/weather/surface-based-observations/synop";
const LINE_BREAK = /\r?\n/u;
const HOUR_MS = 3_600_000;
const FILE_NAME =
  /^wmo_data_0-20000-0-78958_(\d{4})(\d{2})(\d{2})T(\d{2})00\.csv$/u;

/**
 * The environment of the stack script: ours, minus anything that names a
 * register database, wis2box drop or broker, so the script's own throwaway
 * values apply (it refuses a database that is not the journeys' own).
 */
function stackEnvironment(): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {
    ...processEnv,
    ENVIRONMENT: "local",
  };
  for (const name of Object.keys(env)) {
    if (name.startsWith("EREGISTER_") || name.startsWith("WIS2BOX_")) {
      // child_process leaves out variables whose value is undefined.
      env[name] = undefined;
    }
  }
  // A plain record: NODE_ENV, which the Next.js types require, comes through
  // with the rest of processEnv.
  return env as NodeJS.ProcessEnv;
}

function stack(command: "reset-wis2" | "drain-wis2"): string[] {
  return execFileSync("bash", [STACK_SCRIPT, command], {
    encoding: "utf8",
    env: stackEnvironment(),
  })
    .trim()
    .split("\n");
}

/** Deletes the stand-in drop only: never any other directory the stack names. */
function removeDrop(path: string): void {
  if (!isAbsolute(path) || basename(path) !== DROP_NAME) {
    throw new Error(`Refusing to delete ${path}: not the journey's own drop.`);
  }
  rmSync(path, { force: true, recursive: true });
}

/** Parses the one-row csv2bufr file the register writes into column: value. */
function readRow(csv: string): Record<string, string> {
  const [header, row] = csv.trim().split(LINE_BREAK);
  const names = (header ?? "").split(",");
  const values = (row ?? "").split(",");
  return Object.fromEntries(names.map((name, i) => [name, values[i] ?? ""]));
}

interface Send {
  status: string;
  target: string;
}

test("an approved observation reaches the wis2box drop as a WIS2 file", {
  tag: ["@journey-eregister-wis2", "@smoke"],
}, async ({ browser }) => {
  test.skip(
    !(await isJourneyStack(API_URL)),
    "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh; fails in CI, #4342)."
  );
  const context = await browser.newContext({
    storageState: await freshStorageState(
      REGISTER_ACCOUNT_INDEX,
      accountPool(processEnv)[0]
    ),
  });
  let drop: string | undefined;

  try {
    // Start clean: an earlier attempt's observation, send and file.
    stack("reset-wis2");
    const [, dropDirectory] = stack("drain-wis2");
    drop = dropDirectory;
    expect(drop).toBeTruthy();
    removeDrop(drop as string);

    const page = await context.newPage();
    await page.goto("/wxproducts/hourly");
    await page.getByRole("button", { name: "New observation" }).click();
    // The form starts empty, so key what every hour reports.
    for (const [label, value] of [
      ["Visibility (km) (km)", "10"],
      ["Total Cloud (N)", "6"],
      ["Wind Direction ((ddd) dd)", "07"],
      ["Wind Speed ((fmfm) ff)", "14"],
      ["Air Temperature (TTT)", "271"],
      ["Wet Bulb (T'dT'd)", "0230"],
      ["Barometer as Read (Bar.)", "1013.5"],
    ] as const) {
      await page.getByLabel(label, { exact: true }).fill(value);
    }
    // The station's fixed pressure amounts load after the form; a confirmation
    // opened before they arrive is dropped by the form, so wait for them.
    await expect(page.getByLabel("QFE amount (hPa)")).toHaveValue("0.3");
    await page.getByRole("button", { name: "Save and approve" }).click();

    // A main hour (00, 06, 12, 18 UTC) asks for the missing 24 hour groups
    // first; the notes only advise, so approve anyway.
    const approveAnyway = page.getByRole("button", { name: "Approve anyway" });
    const queued = page
      .getByRole("status")
      .filter({ hasText: "Queued for WIS2" });
    await expect(approveAnyway.or(queued)).toBeVisible();
    if (await approveAnyway.isVisible()) {
      await approveAnyway.click();
    }
    await expect(queued).toBeVisible();

    // Approval alone sends nothing: the file reaches the drop only when the
    // worker's transfer runs.
    expect(() => readdirSync(drop as string)).toThrow();
    const [handled] = stack("drain-wis2");
    expect(handled).toBe("1");

    // Exactly one file, under the dataset topic, named for the station and hour.
    const files = readdirSync(join(drop as string, TOPIC));
    expect(files).toHaveLength(1);
    const name = files[0] as string;
    const named = FILE_NAME.exec(name);
    expect(named, `file name ${name}`).not.toBeNull();
    const [, year = "", month = "", day = "", hour = ""] = named ?? [];
    const observed = Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour)
    );
    expect(Math.abs(Date.now() - observed)).toBeLessThan(2 * HOUR_MS);

    // The message: station 78958 (WIGOS 0-20000-0-78958), the observation's
    // hour, and the readings the observer keyed (27.1 C = 300.25 K; 14 kt =
    // 7.2 m/s; wind from 070; barometer 1013.5 hPa with the station's fixed
    // amounts).
    const row = readRow(
      readFileSync(join(drop as string, TOPIC, name), "utf8")
    );
    expect(row).toMatchObject({
      wsi_series: "0",
      wsi_issuer: "20000",
      wsi_issue_number: "0",
      wsi_local: "78958",
      wmo_block_number: "78",
      wmo_station_number: "958",
      year: String(Number(year)),
      month: String(Number(month)),
      day: String(Number(day)),
      hour: String(Number(hour)),
      minute: "0",
      air_temperature: "300.25",
      wind_direction: "70",
      wind_speed: "7.2",
      station_pressure: "101350",
      msl_pressure: "101450",
    });

    // The register's own record of the transfer: the WIS2 send is now "sent".
    const listed = await context.request.get(
      "/api/v1/eregister/observations?kind=SYNOP&station_id=78958&limit=5"
    );
    expect(listed.status()).toBe(200);
    const { observations } = (await listed.json()) as {
      observations: { id: string }[];
    };
    expect(observations).toHaveLength(1);
    const history = await context.request.get(
      `/api/v1/eregister/observations/${observations[0]?.id}/sends`
    );
    expect(history.status()).toBe(200);
    const { sends } = (await history.json()) as { sends: Send[] };
    expect(sends.filter((item) => item.target === "wis2")).toEqual([
      expect.objectContaining({ status: "sent", target: "wis2" }),
    ]);
  } finally {
    if (drop) {
      removeDrop(drop);
    }
    await context.close();
  }
});
