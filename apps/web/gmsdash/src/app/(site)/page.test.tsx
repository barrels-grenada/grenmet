import { act, render, screen } from "@testing-library/react";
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
const check = vi.fn<typeof fetch>();

/** Moves the clock and lets the answer to the refresh check arrive. */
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
    check.mockReset();
    check.mockImplementation(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", check);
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
    expect(check).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(loadOverview).not.toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: "Sign in to get started" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: NO_ACCESS })).toBeNull();
  });

  it("refreshes while visible and on return, until unmount", async () => {
    vi.useFakeTimers();
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("visible");
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([ENTITLED]);
    const { unmount } = render(await Home());
    expect(router.refresh).not.toHaveBeenCalled();
    await advance(59_999);
    expect(router.refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(180_000);
    // A hidden tab asks nothing at all, not even whether it could refresh.
    expect(check).toHaveBeenCalledTimes(1);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(0);
    expect(router.refresh).toHaveBeenCalledTimes(2);
    unmount();
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(60_000);
    expect(check).toHaveBeenCalledTimes(2);
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "the network is gone",
      () => Promise.reject(new TypeError("Failed to fetch")),
    ],
    [
      "the API is down",
      () => Promise.resolve(new Response(null, { status: 503 })),
    ],
  ])("keeps the old page, says so and tries again when %s", async (_, fail) => {
    vi.useFakeTimers();
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([ENTITLED]);
    vi.mocked(loadOverview).mockResolvedValueOnce(OVERVIEW);
    check.mockImplementationOnce(fail);
    render(await Home());
    await advance(60_000);
    // router.refresh() here would make Next.js leave the page.
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.getByText("METAR TGPY")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not refresh");
    await advance(60_000);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("warns on a missed refresh until a new overview arrives", async () => {
    vi.useFakeTimers();
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([ENTITLED]);
    vi.mocked(loadOverview).mockResolvedValueOnce(OVERVIEW);
    const { rerender } = render(await Home());
    expect(screen.getByText("Observed 6 min ago.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    // The check passed, but no new server tree came.
    await advance(75_000);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("METAR TGPY")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not refresh");
    vi.mocked(loadOverview).mockResolvedValueOnce({
      ...OVERVIEW,
      now: OVERVIEW.now + 75_000,
    });
    rerender(await Home());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Observed 7 min ago.")).toBeInTheDocument();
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
