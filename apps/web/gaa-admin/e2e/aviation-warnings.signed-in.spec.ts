import { expect, test } from "@playwright/test";
import { processEnv } from "../../../../tests/kit";
import { isStagingOrLocalOrigin } from "../src/lib/aviationmet/staging-origin";

// Aerodrome warning journey on the Met desk (/wxproducts/warnings): forecaster A
// drafts, forecaster B checks, A issues, A cancels. Written for staging and NOT
// run there yet: it needs two people on the GMS organisation (aviationmet
// entitlement and keys granted, ADR-0080 grants), each with the forecaster and
// the checker role, and their signed-in storage states. The organisation must
// require a second person (`require_second_person`): when it does not, a drafter
// may check their own draft, and the disabled buttons pass or fail by timing.
// Issuing writes a transmission and an outbox record, so when both
// storage states are set the spec fails hard (beforeAll) unless the origin is a
// staging host (*.staging.barrels.gd) or a local one (localhost, 127.0.0.1,
// [::1], *.localhost); see src/lib/aviationmet/staging-origin.ts. With no storage
// states set it skips.

const STATE_A = processEnv.E2E_AVIATION_STATE_A;
const STATE_B = processEnv.E2E_AVIATION_STATE_B;
const ORIGIN = processEnv.E2E_GMS_ORIGIN ?? "https://gms.staging.barrels.gd";
const PATH = "/wxproducts/warnings";
const MARKER = `E2E ${Date.now().toString(36)}`;
const ROW = new RegExp(MARKER, "iu");

test.beforeAll(() => {
  if (STATE_A && STATE_B && !isStagingOrLocalOrigin(ORIGIN)) {
    throw new Error(
      `Refusing to run the aviation warnings journey against ${ORIGIN}: it must be a staging or local host.`
    );
  }
});

test("a warning is drafted, checked by a second forecaster, issued and cancelled", {
  tag: "@journey-aviation-warnings",
}, async ({ browser }) => {
  test.skip(
    !(STATE_A && STATE_B),
    "Needs E2E_AVIATION_STATE_A and E2E_AVIATION_STATE_B (two staging forecasters; a manual journey no workflow runs yet, #4344, docs/testing.md)."
  );

  const drafter = await browser.newContext({
    baseURL: ORIGIN,
    storageState: STATE_A,
  });
  const checker = await browser.newContext({
    baseURL: ORIGIN,
    storageState: STATE_B,
  });
  const a = await drafter.newPage();
  const detailOf = (page: typeof a) =>
    page.getByRole("region", { name: "Warning detail" });
  const b = await checker.newPage();

  await a.goto(PATH);
  await a.getByRole("button", { name: "Draft a warning" }).click();
  await a.getByLabel("Aerodrome (ICAO)").fill("TGPY");
  // The form starts with no hazard and no trend: the forecaster chooses.
  await a.getByLabel("Phenomenon").selectOption("thunderstorm");
  await a.getByLabel("Trend").selectOption("no_change");
  await a.getByLabel("Remarks").fill(MARKER);
  await a.getByRole("button", { name: "Save draft" }).click();
  await expect(
    detailOf(a).getByText("Draft, waiting for a check").first()
  ).toBeVisible();
  // The drafter cannot check or issue their own draft.
  await expect(
    a.getByRole("button", { name: "Check", exact: true })
  ).toBeDisabled();
  await expect(
    a.getByRole("button", { name: "Issue", exact: true })
  ).toBeDisabled();

  await b.goto(PATH);
  await b.getByText(ROW).first().click();
  await b.getByRole("button", { name: "Check", exact: true }).click();
  await expect(
    detailOf(b).getByText("Checked, ready to issue").first()
  ).toBeVisible();
  // The checker cannot issue.
  await expect(
    b.getByRole("button", { name: "Issue", exact: true })
  ).toBeDisabled();

  await a.reload();
  await a.getByText(ROW).first().click();
  await a.getByRole("button", { name: "Issue", exact: true }).click();
  await expect(detailOf(a).getByText("In force").first()).toBeVisible();
  await expect(a.getByRole("list", { name: "Transmission log" })).toBeVisible();

  await a.getByLabel("Cancel reason").fill("Storm moved away.");
  await a.getByRole("button", { name: "Cancel warning" }).click();
  await a.getByRole("button", { name: "Confirm cancel" }).click();
  await expect(detailOf(a).getByText("Cancelled").first()).toBeVisible();

  await drafter.close();
  await checker.close();
});
