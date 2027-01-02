import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import PrivacyPage from "./page";

const TURNSTILE = /Cloudflare Turnstile/u;
const THIRTY = /deleted 7 days after the last confirmation email/u;
const BOTH_SERVICES = /Google Analytics and PostHog/u;
const COUNTED = /whether or not you accept\s+analytics/u;
const REGIONS =
  /Outside the European\s+Union, Iceland,\s+Liechtenstein, Norway and the United Kingdom it is on/u;
const IP_ADDRESS = /receive your IP address/u;
const IDENTIFIER = /stores an anonymous identifier there/u;

it("states the retention periods and the Turnstile processing", () => {
  render(<PrivacyPage />);
  expect(screen.getByText(TURNSTILE)).toBeTruthy();
  expect(screen.getByText(THIRTY)).toBeTruthy();
});

it("names both analytics services, what they receive and how to withdraw", () => {
  render(<PrivacyPage />);
  expect(
    screen.getByRole("heading", { name: "Analytics and cookies" })
  ).toBeTruthy();
  expect(screen.getByText(BOTH_SERVICES)).toBeTruthy();
  expect(screen.getByText(COUNTED)).toBeTruthy();
  expect(screen.getByText(REGIONS)).toBeTruthy();
  expect(screen.getByText(IP_ADDRESS)).toBeTruthy();
  expect(screen.getByText(IDENTIFIER)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Privacy choices" })).toBeTruthy();
});
