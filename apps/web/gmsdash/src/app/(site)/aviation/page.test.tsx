import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GuidanceApiError,
  getLatestTafs,
  listMyOrganisations,
} from "@/lib/api";
import AviationPage from "./page";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/api", () => {
  class GuidanceApiError extends Error {
    readonly status: number;
    constructor(status: number, detail: string) {
      super(detail);
      this.status = status;
    }
  }
  return {
    GuidanceApiError,
    getLatestTafs: vi.fn(),
    listMyOrganisations: vi.fn(),
  };
});
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn().mockResolvedValue({ accessToken: "token" }),
}));

const ORG = {
  entitled: true,
  id: "org-1",
  name: "Airline",
  request_status: null,
  role: "admin",
};
const READ_AT = /^This page was read at /u;
const NONE_ISSUED = /No TAF has been issued yet/u;
const COULD_NOT_LOAD = /could not be loaded/u;
const NOT_ENABLED = "Access is not enabled yet";
const props = { searchParams: Promise.resolve({}) };

describe("aviation page", () => {
  beforeEach(() => {
    vi.mocked(getLatestTafs).mockReset();
    vi.mocked(listMyOrganisations).mockReset();
    vi.mocked(listMyOrganisations).mockResolvedValue([ORG]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("says when an open TAF was read, and drops it once it is cancelled", async () => {
    vi.useFakeTimers();
    vi.mocked(getLatestTafs).mockResolvedValue({
      data: [
        {
          aerodrome: "TGPY",
          issued_at: "2026-12-16T11:00:00Z",
          message_type: "TAF",
          text: "TAF TGPY 161100Z",
          valid_from: "2026-12-16T12:00:00Z",
          valid_to: "2026-12-17T12:00:00Z",
        },
      ],
    });
    const { rerender } = render(await AviationPage(props));
    expect(
      screen.getByRole("heading", { level: 2, name: "TAF TGPY" })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Grenada Meteorological Service")
    ).toBeInTheDocument();
    expect(screen.queryByText(READ_AT)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(6 * 60_000);
    });
    expect(screen.getByText(READ_AT)).toBeInTheDocument();
    expect(router.refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(router.refresh).toHaveBeenCalledOnce();
    vi.mocked(getLatestTafs).mockResolvedValue({ data: [] });
    rerender(await AviationPage(props));
    expect(screen.queryByText(READ_AT)).toBeNull();
    expect(screen.queryByText("TAF TGPY")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(NONE_ISSUED);
  });

  it("shows the empty state", async () => {
    vi.mocked(getLatestTafs).mockResolvedValue({ data: [] });
    render(await AviationPage(props));
    expect(screen.getByRole("status")).toHaveTextContent(NONE_ISSUED);
  });

  it("shows an error state when the API refuses", async () => {
    vi.mocked(getLatestTafs).mockRejectedValue(
      new GuidanceApiError(503, "down")
    );
    render(await AviationPage(props));
    expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_LOAD);
  });

  it("does not call the API for an organisation without the entitlement", async () => {
    vi.mocked(listMyOrganisations).mockResolvedValue([
      { ...ORG, entitled: false },
    ]);
    render(await AviationPage(props));
    expect(screen.getByText(NOT_ENABLED)).toBeInTheDocument();
    expect(getLatestTafs).not.toHaveBeenCalled();
  });
});
