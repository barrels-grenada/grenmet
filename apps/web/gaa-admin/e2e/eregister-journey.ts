import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { processEnv } from "../../../../tests/kit";

const STACK_SCRIPT = resolve(
  process.cwd(),
  "../../../scripts/verification/e2e-api.sh"
);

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

export async function enterSynop(page: Page): Promise<void> {
  await page.getByRole("button", { name: "New observation" }).click();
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
}
