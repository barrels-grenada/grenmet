import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_REQUIRED } from "@/data/action-result";

const openScan = vi.fn();
const goToScan = vi.fn();
const goToSignIn = vi.fn();

vi.mock("@/data/scan-actions", () => ({
  openScan: (...a: unknown[]) => openScan(...a),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/navigation", () => ({
  goToScan: (...a: unknown[]) => goToScan(...a),
  goToSignIn: (...a: unknown[]) => goToSignIn(...a),
}));

import { OpenScan } from "./open-scan";

const LISTING = "22222222-2222-4222-8222-222222222222";
const RETURN_TO = `/dash/events/${LISTING}/door`;
const LINK =
  "https://scan.example.test/open#grant=grant-token-for-tests-0123456789";

function show() {
  render(<OpenScan listingId={LISTING} returnTo={RETURN_TO} />);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("OpenScan", () => {
  it("creates the job and follows the link it gets", async () => {
    openScan.mockResolvedValue({ ok: true, grantLink: LINK });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Open Scan" }));

    await waitFor(() => expect(goToScan).toHaveBeenCalledWith(LINK));
    expect(openScan).toHaveBeenCalledWith(LISTING);
    expect(document.body.textContent).not.toContain("grant-token");
  });

  it("removes the button and says why when the member lacks the role", async () => {
    openScan.mockResolvedValue({
      ok: false,
      error: "Your role here can't open Scan.",
      forbidden: true,
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Open Scan" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "can't open Scan"
    );
    expect(screen.queryByRole("button", { name: "Open Scan" })).toBeNull();
    expect(goToScan).not.toHaveBeenCalled();
  });

  it("frees the button and says so when no answer arrives", async () => {
    openScan.mockRejectedValue(new TypeError("Failed"));
    show();
    fireEvent.click(screen.getByRole("button", { name: "Open Scan" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    expect(screen.getByRole("button", { name: "Open Scan" })).toBeEnabled();
    expect(goToScan).not.toHaveBeenCalled();
  });

  it("keeps the button after another refusal so the member can try again", async () => {
    openScan.mockResolvedValue({
      ok: false,
      error: "Couldn't open Scan. Try again.",
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Open Scan" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    expect(screen.getByRole("button", { name: "Open Scan" })).toBeEnabled();
  });

  it("sends a signed-out member to sign in and back", async () => {
    openScan.mockResolvedValue({ ok: false, error: SIGN_IN_REQUIRED });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Open Scan" }));

    await waitFor(() => expect(goToSignIn).toHaveBeenCalledWith(RETURN_TO));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
