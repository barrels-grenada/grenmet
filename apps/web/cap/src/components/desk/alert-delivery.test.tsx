import type { CapDeliveryChannelPublic } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/desk/alerts/[id]/delivery-actions", () => ({
  retryDelivery: vi.fn(),
}));

import { AlertDelivery } from "./alert-delivery";

const PUSH_ROW = /Browser push/u;
const NOT_LOADED = /could not be loaded/u;
const RETRY_NAME = /^Retry /u;
const ALERT = "11111111-2222-4333-8444-555555555555";
const base = { attempts: 0, key: "email", label: "Email" } as const;

describe("AlertDelivery", () => {
  it("shows each channel with status, attempts and the error class", () => {
    const channels: CapDeliveryChannelPublic[] = [
      { ...base, status: "succeeded", attempts: 1 },
      {
        attempts: 3,
        key: "push",
        label: "Browser push",
        last_error_class: "HTTPStatusError",
        status: "failed",
        updated_at: "2026-12-17T12:00:00Z",
      },
      { attempts: 0, key: "wis2box", label: "WIS2", status: "not_configured" },
    ];
    render(<AlertDelivery alertId={ALERT} channels={channels} />);
    const push = screen.getByRole("row", { name: PUSH_ROW });
    expect(within(push).getByText("Failed")).toBeTruthy();
    expect(within(push).getByText("HTTPStatusError")).toBeTruthy();
    expect(within(push).getByText("3")).toBeTruthy();
    expect(screen.getByText("Not set up")).toBeTruthy();
    expect(screen.getByText("Delivered")).toBeTruthy();
  });

  it("says plainly when the read failed, never implying delivery", () => {
    render(<AlertDelivery alertId={ALERT} channels={null} />);
    expect(screen.getByRole("status").textContent).toMatch(NOT_LOADED);
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("AlertDelivery retry", () => {
  const failed: CapDeliveryChannelPublic[] = [
    { ...base, status: "failed", last_error_class: "HTTPStatusError" },
    { attempts: 1, key: "push", label: "Browser push", status: "succeeded" },
  ];

  it("offers Retry only on a failed channel, only with the permission", () => {
    const { rerender } = render(
      <AlertDelivery alertId={ALERT} canRetry channels={failed} />
    );
    expect(screen.getAllByRole("button", { name: RETRY_NAME })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Retry Email" })).toBeTruthy();
    rerender(<AlertDelivery alertId={ALERT} channels={failed} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers Retry only on a picture once the warning is over", () => {
    render(
      <AlertDelivery
        alertId={ALERT}
        canRetry
        channels={[
          { ...base, status: "failed" },
          { attempts: 1, key: "map", label: "Map image", status: "failed" },
        ]}
        picturesOnly
      />
    );
    expect(screen.getAllByRole("button", { name: RETRY_NAME })).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Retry Map image" })
    ).toBeTruthy();
  });
});
