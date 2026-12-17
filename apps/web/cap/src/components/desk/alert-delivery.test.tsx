import type { CapDeliveryChannelPublic } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AlertDelivery } from "./alert-delivery";

const PUSH_ROW = /Browser push/u;
const NOT_LOADED = /could not be loaded/u;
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
    render(<AlertDelivery channels={channels} />);
    const push = screen.getByRole("row", { name: PUSH_ROW });
    expect(within(push).getByText("Failed")).toBeTruthy();
    expect(within(push).getByText("HTTPStatusError")).toBeTruthy();
    expect(within(push).getByText("3")).toBeTruthy();
    expect(screen.getByText("Not set up")).toBeTruthy();
    expect(screen.getByText("Delivered")).toBeTruthy();
  });

  it("says plainly when the read failed, never implying delivery", () => {
    render(<AlertDelivery channels={null} />);
    expect(screen.getByRole("status").textContent).toMatch(NOT_LOADED);
    expect(screen.queryByRole("table")).toBeNull();
  });
});
