import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { clockAction } from "@/app/[orgSlug]/me/clock/actions";
import { ClockForm } from "./clock-form";

vi.mock("@/app/[orgSlug]/me/clock/actions", () => ({ clockAction: vi.fn() }));

const ALREADY_RE = /Already recorded/u;
const KEY_1 = "clock-aaaaaaaa";
const KEY_2 = "clock-bbbbbbbb";

function keyValue() {
  return (
    document.querySelector('input[name="idempotency_key"]') as HTMLInputElement
  ).value;
}

describe("ClockForm", () => {
  it("says already recorded for a duplicate and moves to a new key", async () => {
    vi.mocked(clockAction).mockResolvedValue({
      status: "done",
      message: "",
      nextKey: KEY_2,
      result: {
        action: "ARRIVED",
        duplicate: true,
        site_name: "Tower",
        attendance: { shift_code: "M" },
        punch: { status: "PENDING", punched_at: "2026-12-17T12:00:00Z" },
      } as never,
    });
    render(
      <ClockForm
        idempotencyKey={KEY_1}
        initialCode="clock-code-1"
        orgSlug="gaa"
      />
    );
    expect(keyValue()).toBe(KEY_1);
    fireEvent.click(screen.getByRole("button", { name: "Clock in or out" }));
    await waitFor(() =>
      expect(screen.getByText(ALREADY_RE)).toBeInTheDocument()
    );
    expect(keyValue()).toBe(KEY_2);
  });
});
