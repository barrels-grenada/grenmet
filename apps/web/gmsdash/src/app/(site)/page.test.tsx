import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listMyOrganisations } from "@/lib/api";
import { loadOverview } from "@/lib/load-overview";
import { getSession } from "@/lib/session";
import Home, { metadata } from "./page";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/api", () => ({ listMyOrganisations: vi.fn() }));
vi.mock("@/lib/load-overview", () => ({
  loadOverview: vi.fn().mockResolvedValue({
    guidanceNote: "No model run yet.",
    metar: { metar: null },
    now: 0,
    run: null,
    summary: null,
    tafs: [],
    warnings: [],
  }),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));

const SIGNED_IN = {
  accessToken: "token",
  email: "person@example.test",
  name: "Person",
};
const ENABLE = /can ask GMS to enable the dashboard/u;
const NOT_A_MEMBER = /You are not a member of an organisation yet/u;
const NO_ACCESS = "You do not have access yet";
const ENTITLED = {
  id: "org-2",
  name: "Ready Org",
  role: "owner",
  entitled: true,
  request_status: null,
};

const OVERVIEW = {
  guidanceNote: null,
  metar: {
    metar: {
      icao: "TGPY",
      observed_at: "2026-12-23T11:54:00Z",
      raw_text: "METAR TGPY",
    },
  },
  now: Date.parse("2026-12-23T12:00:00Z"),
  run: null,
  summary: null,
  tafs: [],
  warnings: [],
};
const READ_AT = /^This page was read at 8:00 am\./u;
const ask = vi.fn<typeof fetch>();

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("home page metadata", () => {
  it("titles the home page once, without the layout template repeating the name", () => {
    expect(metadata.title).toEqual({ absolute: "GMS Pro" });
  });
});

describe("home page states", () => {
  beforeEach(() => {
    router.refresh.mockClear();
    ask.mockClear();
    vi.stubGlobal("fetch", ask);
    vi.mocked(getSession).mockReset();
    vi.mocked(listMyOrganisations).mockReset();
    vi.mocked(loadOverview).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("signed out: offers sign-in and no access notice", async () => {
    vi.useFakeTimers();
    vi.mocked(getSession).mockResolvedValue(null);
    render(await Home());
    await advance(60_000);
    expect(ask).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(loadOverview).not.toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: "Sign in to get started" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: NO_ACCESS })).toBeNull();
  });

  it("asks nothing by itself and says when the open page was read", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(OVERVIEW.now);
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([ENTITLED]);
    vi.mocked(loadOverview).mockResolvedValueOnce(OVERVIEW);
    const { rerender } = render(await Home());
    expect(screen.getByText("Observed 6 min ago.")).toBeInTheDocument();
    expect(screen.queryByText(READ_AT)).toBeNull();
    await advance(10 * 60_000);
    expect(screen.getByText("Observed 16 min ago.")).toBeInTheDocument();
    expect(screen.getByText("METAR TGPY")).toBeInTheDocument();
    expect(screen.getByText(READ_AT)).toBeInTheDocument();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(ask).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(router.refresh).toHaveBeenCalledOnce();
    vi.mocked(loadOverview).mockResolvedValueOnce({
      ...OVERVIEW,
      now: OVERVIEW.now + 10 * 60_000,
    });
    rerender(await Home());
    expect(screen.queryByText(READ_AT)).toBeNull();
    expect(screen.getByText("Observed 16 min ago.")).toBeInTheDocument();
  });

  it("signed in with no organisation: the no-organisation notice under Your organisations", async () => {
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([]);
    render(await Home());
    expect(
      screen.getByRole("heading", { level: 2, name: "Your organisations" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 3, name: NO_ACCESS })
    ).toBeInTheDocument();
    expect(screen.getByText(NOT_A_MEMBER)).toBeInTheDocument();
    expect(screen.queryByText(ENABLE)).toBeNull();
  });

  it("signed in to an organisation without dashboard access: the request line, not the no-organisation notice", async () => {
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([
      {
        id: "org-1",
        name: "Example Org",
        role: "member",
        entitled: false,
        request_status: null,
      },
    ]);
    render(await Home());
    expect(loadOverview).not.toHaveBeenCalled();
    expect(screen.getByText(ENABLE)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Request access" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: NO_ACCESS })).toBeNull();
  });

  it("signed in to an entitled organisation: no request line", async () => {
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([ENTITLED]);
    render(await Home());
    expect(loadOverview).toHaveBeenCalledWith("token", "org-2");
    expect(
      screen.getByRole("heading", { level: 1, name: "Overview" })
    ).toBeInTheDocument();
    expect(screen.getByText("No model run yet.")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open meteogram" })
    ).toBeInTheDocument();
    expect(screen.queryByText(ENABLE)).toBeNull();
  });

  it("names the loaded point in the header", async () => {
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([ENTITLED]);
    vi.mocked(loadOverview).mockResolvedValueOnce({
      guidanceNote: null,
      metar: { metar: null },
      now: 0,
      run: {
        attribution: "attr",
        label: "ECMWF IFS",
        pointName: "Lauriston Airport (Carriacou)",
        runTime: "2026-12-19T06:00:00Z",
      },
      summary: null,
      tafs: [],
      warnings: [],
    });
    render(await Home());
    expect(
      screen.getByText("Ready Org · Lauriston Airport (Carriacou)")
    ).toBeInTheDocument();
  });
});
