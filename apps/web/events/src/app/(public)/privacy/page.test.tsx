import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import PrivacyPage from "./page";

const TURNSTILE = /Cloudflare Turnstile/u;
const THIRTY = /7 days after the last confirmation email/u;
const BOTH_SERVICES = /Google Analytics\s+and PostHog count/u;
const COUNTED = /whether or not you accept analytics/u;
const REGIONS =
  /Outside\s+the\s+European\s+Union,\s+Iceland,\s+Liechtenstein,\s+Norway,\s+the\s+United\s+Kingdom,\s+Gibraltar,\s+Jersey,\s+Guernsey\s+and\s+the\s+Isle\s+of\s+Man\s+it\s+is\s+on/u;
const ACCOUNT_NUMBER = /under your\s+Barrels account number/u;
const UNDER_13 = /shows you are under\s+13/u;
const IP_ADDRESS = /Both services receive your IP address/u;
const IDENTIFIER = /PostHog stores an identifier there/u;
const LOCATION_OFF = /location lookup is switched off/u;

it("states the retention periods and the Turnstile processing", () => {
  render(<PrivacyPage />);
  expect(screen.getByRole("heading", { name: "Privacy" })).toBeTruthy();
  expect(screen.getByText(TURNSTILE)).toBeTruthy();
  expect(screen.getByText(THIRTY)).toBeTruthy();
});

it("says what PostHog and Google Analytics receive while it is on", () => {
  render(<PrivacyPage />);
  expect(
    screen.getByRole("heading", { name: "Analytics and cookies" })
  ).toBeTruthy();
  expect(screen.getByText(BOTH_SERVICES)).toBeTruthy();
  expect(screen.getByText(COUNTED)).toBeTruthy();
  expect(screen.getByText(REGIONS)).toBeTruthy();
  expect(screen.getByText(ACCOUNT_NUMBER)).toBeTruthy();
  expect(screen.getByText(UNDER_13)).toBeTruthy();
  expect(screen.getByText(IP_ADDRESS)).toBeTruthy();
  expect(screen.getByText(IDENTIFIER)).toBeTruthy();
  expect(screen.getByText(LOCATION_OFF)).toBeTruthy();
});
