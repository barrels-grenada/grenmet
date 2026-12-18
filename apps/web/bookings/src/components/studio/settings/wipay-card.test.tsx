import type { MerchantAccountPublic } from "@barrelsgd/api-client";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/studio/[orgSlug]/settings/wipay-actions", () => ({
  saveWipayAccountAction: vi.fn(),
  setWipayEnabledAction: vi.fn(),
  startWipayTestCheckoutAction: vi.fn(),
}));

import { saveWipayAccountAction } from "@/app/studio/[orgSlug]/settings/wipay-actions";
import type { WipayCardProps } from "./wipay-card";
import { WipayCard } from "./wipay-card";

const SWITCH_OFF = /Take WiPay deposits: off/u;
const SWITCH_ON = /Take WiPay deposits: on/u;
const LOAD_FAILED = /We could not load your WiPay account/u;
const TEST_PAID = /Test payment received/u;
const ORG = "sea-salt";
const NOW = "2026-11-30T09:00:00Z";

function account(
  overrides: Partial<MerchantAccountPublic> = {}
): MerchantAccountPublic {
  return {
    provider: "wipay",
    environment: "sandbox",
    enabled: false,
    has_credentials: true,
    has_webhook_secret: true,
    sandbox_verified_at: null,
    live_approved_at: null,
    updated_at: NOW,
    ...overrides,
  };
}

function card(overrides: Partial<WipayCardProps> = {}) {
  return render(
    <WipayCard
      account={null}
      editable
      orgSlug={ORG}
      testNotice={null}
      unavailable={false}
      {...overrides}
    />
  );
}

const STATUS = (label: string) => new RegExp(`Status: ${label}\\.`, "u");
const TEST_CHECKOUT = { name: "Run a test checkout" };
const SWITCH = (name: string) => ({ name, role: "switch" });

describe("WipayCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows not set up, with no test checkout and the switch held off", () => {
    card();
    expect(screen.getByText(STATUS("Not set up"))).toBeTruthy();
    expect(screen.queryByRole("button", TEST_CHECKOUT)).toBeNull();
    expect(screen.getByRole("switch", { name: SWITCH_OFF })).toBeDisabled();
  });

  it("shows sandbox and offers the test checkout once the credentials are saved", () => {
    card({ account: account() });
    expect(screen.getByText(STATUS("Sandbox"))).toBeTruthy();
    expect(screen.getByRole("button", TEST_CHECKOUT)).toBeEnabled();
  });

  it("shows sandbox verified and still offers a test checkout", () => {
    card({ account: account({ sandbox_verified_at: NOW }) });
    expect(screen.getByText(STATUS("Sandbox verified"))).toBeTruthy();
    expect(screen.getByRole("button", TEST_CHECKOUT)).toBeEnabled();
  });

  it("shows live once approved, with no test checkout", () => {
    card({
      account: account({
        environment: "live",
        sandbox_verified_at: NOW,
        live_approved_at: NOW,
        enabled: true,
      }),
    });
    expect(screen.getByText(STATUS("Live"))).toBeTruthy();
    expect(screen.queryByRole("button", TEST_CHECKOUT)).toBeNull();
    expect(screen.getByRole("switch", { name: SWITCH_ON })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("reflects the enabled flag on the switch", () => {
    card({ account: account({ enabled: false }) });
    const toggle = screen.getByRole("switch", {
      name: SWITCH_OFF,
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toBeEnabled();
  });

  it("keeps the wanted switch value in the form, so a save resent after confirming it's you keeps it", () => {
    // After "Confirm it's you" the form is resubmitted with no submit button
    // (#3672), so the value cannot ride on the button itself.
    for (const enabled of [false, true]) {
      const { unmount } = card({ account: account({ enabled }) });
      const form = screen.getByRole("switch").closest("form");
      expect(form).not.toBeNull();
      expect(new FormData(form as HTMLFormElement).get("enabled")).toBe(
        enabled ? "false" : "true"
      );
      unmount();
    }
  });

  it("never shows a saved secret: the secret boxes are empty and say saved", () => {
    const { container } = card({ account: account() });
    const secrets = container.querySelectorAll<HTMLInputElement>(
      'input[type="password"]'
    );
    expect(secrets).toHaveLength(2);
    for (const input of secrets) {
      expect(input.value).toBe("");
      expect(input.getAttribute("value")).toBeNull();
    }
    expect(
      screen.getAllByText("Saved. Type a new one to replace it.")
    ).toHaveLength(2);
    expect(
      container
        .querySelector('input[name="apiKey"]')
        ?.getAttribute("placeholder")
    ).toBe("Saved. Type a new key to replace it.");
  });

  it("says not saved for an account that has no secrets yet", () => {
    card();
    expect(screen.getAllByText("Not saved yet.").length).toBeGreaterThan(0);
  });

  it("shows members the state only, with no forms", () => {
    card({ account: account(), editable: false });
    expect(
      screen.getByText(
        "Only an owner or admin can see or change the WiPay account."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", TEST_CHECKOUT)).toBeNull();
  });

  it("says to reload when the account could not be read", () => {
    card({ unavailable: true });
    expect(screen.getByText(LOAD_FAILED)).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("announces the test checkout result from the return", () => {
    card({
      account: account(),
      testNotice: {
        tone: "success",
        message: "Test payment received. The sandbox account is verified.",
      },
    });
    expect(screen.getByText(TEST_PAID)).toHaveAttribute("role", "status");
  });

  it("names the switch and the save button inside the card", () => {
    card({ account: account() });
    const region = screen.getByRole("region", { name: "WiPay account" });
    expect(
      within(region).getByRole("button", { name: "Save WiPay account" })
    ).toBeTruthy();
    expect(
      within(region).getByRole("switch", SWITCH("Take WiPay deposits: off"))
    ).toBeTruthy();
  });

  it("disables Save and says Saving while the save is in flight", async () => {
    vi.mocked(saveWipayAccountAction).mockImplementation(
      () => new Promise(() => undefined)
    );
    card({ account: account() });
    const save = screen.getByRole("button", { name: "Save WiPay account" });
    fireEvent.click(save);
    const saving = await screen.findByRole("button", { name: "Saving..." });
    expect(saving).toBeDisabled();
  });
});
