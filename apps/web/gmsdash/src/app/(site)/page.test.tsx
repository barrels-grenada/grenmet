import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listMyOrganisations } from "@/lib/api";
import { loadOverview } from "@/lib/load-overview";
import { getSession } from "@/lib/session";
import SignIn from "../signin/page";
import Home, { metadata } from "./page";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(),
  headers: async () => new Headers({ cookie: "gmsdash_session=secret" }),
}));
vi.mock("@/lib/api", () => ({ listMyOrganisations: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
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
  userId: "person",
};
const ENABLE = /can ask GMS to enable the dashboard/u;
const PUBLIC_LINK = "Read warnings without signing in";
const ALERTS_PAGE = /^https:\/\/.+\/alerts$/u;
const NO_WARNINGS = "No warnings in effect";
const NOT_YET = "No warning is in effect yet";
const DUE = /^A warning was due to start\./u;
const NO_FORECAST = "Forecast unavailable.";
const NO_FEED = "Warnings unavailable.";
const STARTS = /^Starts .*18:00 \(Grenada\)$/u;
const EXPIRED = "This forecast has expired.";
const LEVEL_WORDS = /be aware|be prepared|take action|yellow|orange|red\b/iu;
const SUMMARY = "Showers in the afternoon.";
const AS_OF = "2026-12-23T12:15:00Z";
const EMPTY = { as_of: AS_OF, groups: [], activeCount: 0 };
const PERIOD = {
  date: "2026-12-23",
  valid_from: "2026-12-23T11:00:00Z",
  valid_to: "2026-12-24T11:00:00Z",
  source: {
    product_id: "00000000-0000-4000-8000-000000000001",
    revision: 1,
    kind: "morning",
    issued_at: "2026-12-23T11:00:00Z",
    published_at: "2026-12-23T11:02:00Z",
  },
  details: { summary: SUMMARY },
};
const WARNING = {
  identifier: "sample/1",
  event: "Flood",
  headline: "Flood warning",
  areas: ["Grenada"],
  expires: "2026-12-23T13:00:00Z",
  severity: "Severe",
  status: "Actual",
};

function forecast(first: unknown = PERIOD) {
  const later = { ...PERIOD, source: null };
  return {
    as_of: AS_OF,
    base_date: PERIOD.date,
    periods: [first, later, later, later, later],
  };
}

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
    ask.mockReset();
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
    expect(screen.getByRole("link", { name: PUBLIC_LINK })).toHaveAttribute(
      "href",
      expect.stringMatching(ALERTS_PAGE)
    );
    expect(listMyOrganisations).not.toHaveBeenCalled();
  });

  it("offers warnings after a failed sign-in without retrying it", async () => {
    render(
      await SignIn({ searchParams: Promise.resolve({ sign_in: "expired" }) })
    );
    expect(screen.getByRole("link", { name: PUBLIC_LINK })).toBeVisible();
    expect(screen.getByRole("link", { name: "Try again" })).toBeVisible();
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

  it("keeps the overview when only a later membership is entitled", async () => {
    vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
    vi.mocked(listMyOrganisations).mockResolvedValue([
      { ...ENTITLED, id: "org-1", entitled: false },
      ENTITLED,
    ]);
    render(await Home());
    expect(loadOverview).toHaveBeenCalledWith("token", "org-2");
    expect(ask).not.toHaveBeenCalled();
    expect(screen.getByText(ENABLE)).toBeInTheDocument();
  });

  describe("basic home", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(AS_OF));
      vi.mocked(getSession).mockResolvedValue(SIGNED_IN);
      vi.mocked(listMyOrganisations).mockResolvedValue([]);
    });

    it("uses only public weather reads with no organisation", async () => {
      ask.mockResolvedValueOnce(Response.json(EMPTY));
      ask.mockResolvedValueOnce(Response.json(forecast()));
      render(await Home());
      expect(loadOverview).not.toHaveBeenCalled();
      const paths = ask.mock.calls.map(
        ([url]) => new URL(String(url)).pathname
      );
      expect(paths).toEqual([
        "/api/cap/warnings",
        "/api/v1/wxproducts/public/forecast",
      ]);
      for (const [, options] of ask.mock.calls) {
        expect(options).toMatchObject({
          cache: "no-store",
          credentials: "omit",
          redirect: "manual",
          signal: expect.anything(),
        });
        const sent = new Headers(options?.headers);
        expect(sent.has("authorization")).toBe(false);
        expect(sent.has("cookie")).toBe(false);
      }
      expect(screen.getByText(NO_WARNINGS)).toBeVisible();
      const product = screen.getByRole("region", {
        name: "Forecast, issued by GMS",
      });
      expect(product).toHaveTextContent("Issued by GMS");
      expect(product).toHaveTextContent("07:00 (Grenada)");
      expect(product).toHaveTextContent("valid from");
      expect(product).toHaveTextContent("valid until");
      expect(product).toHaveTextContent(SUMMARY);
      expect(screen.queryByRole("note")).toBeNull();
      expect(
        screen.getByRole("link", { name: "Request access" })
      ).toHaveAttribute("href", "/access");
    });

    it.each(["Actual", "Exercise", "Test"])(
      "keeps the %s warning when the forecast times out",
      async (status) => {
        vi.mocked(listMyOrganisations).mockResolvedValue([
          { ...ENTITLED, entitled: false },
        ]);
        const alerts = [{ ...WARNING, status }];
        ask.mockResolvedValueOnce(
          Response.json({
            ...EMPTY,
            activeCount: status === "Actual" ? 1 : 0,
            groups: [{ name: "Flood", alerts }],
          })
        );
        ask.mockRejectedValueOnce(new Error("timeout"));
        render(await Home());
        expect(loadOverview).not.toHaveBeenCalled();
        const page = screen.queryByRole("link", { name: WARNING.headline });
        if (status === "Actual") {
          expect(page).toHaveAttribute(
            "href",
            expect.stringContaining("/alerts/sample%2F1")
          );
          expect(screen.getByText("Orange · Be prepared")).toBeVisible();
        } else {
          // A drill has no page of its own, no level and nothing to do.
          expect(page).toBeNull();
          expect(screen.getByText(WARNING.headline)).toBeVisible();
          expect(
            screen.getByText(`${status}: not a live warning`)
          ).toBeVisible();
          expect(screen.queryByText(LEVEL_WORDS)).toBeNull();
        }
        expect(screen.queryByText(NO_WARNINGS)).toBeNull();
        expect(screen.queryByText(NO_FEED)).toBeNull();
        expect(screen.getByText(NO_FORECAST)).toBeVisible();
        expect(
          screen.getByRole("link", { name: "Check the forecast" })
        ).toHaveAttribute("href", expect.stringContaining("/weather"));
      }
    );

    it("names a warning that starts later, with its start", async () => {
      const later = [
        {
          ...WARNING,
          expires: "2026-12-24T13:00:00Z",
          group: "Flood",
          severity: "Extreme",
          starts: "2026-12-23T22:00:00Z",
        },
      ];
      ask.mockResolvedValueOnce(Response.json({ ...EMPTY, later }));
      ask.mockResolvedValueOnce(Response.json(forecast()));
      render(await Home());
      expect(
        screen.getByRole("link", { name: WARNING.headline })
      ).toHaveAttribute("href", expect.stringContaining("/alerts/sample%2F1"));
      expect(screen.getByText("Red · Take action now")).toBeVisible();
      expect(screen.getByText("Grenada")).toBeVisible();
      expect(screen.getByText(STARTS)).toBeVisible();
      expect(screen.getByText(NOT_YET)).toBeVisible();
      expect(screen.queryByText(NO_WARNINGS)).toBeNull();
      expect(screen.queryByText(NO_FEED)).toBeNull();
    });

    it("stops saying that no warning is in effect at the earliest start", async () => {
      // Its own moment: the page's clock goes on for every page read at one moment.
      vi.setSystemTime(Date.parse(AS_OF) - 2000);
      const start = (
        identifier: string,
        starts: string,
        status = "Actual"
      ) => ({
        ...WARNING,
        expires: "2026-12-24T13:00:00Z",
        group: "Flood",
        identifier,
        starts,
        status,
      });
      const later = [
        start("sample/3", "2026-12-23T22:00:00Z"),
        start("sample/4", "2026-12-23T12:20:00Z"),
        // A drill that starts changes nothing for the reader.
        start("sample/5", "2026-12-23T12:16:00Z", "Exercise"),
      ];
      ask.mockResolvedValueOnce(Response.json({ ...EMPTY, later }));
      ask.mockResolvedValueOnce(Response.json(forecast()));
      render(await Home());
      await advance(3 * 60_000);
      expect(screen.getByText(NOT_YET)).toBeVisible();
      await advance(2 * 60_000 + 2000);
      expect(screen.queryByText(NOT_YET)).toBeNull();
      expect(screen.queryByText(NO_WARNINGS)).toBeNull();
      expect(screen.getByText(DUE)).toBeVisible();
      expect(
        screen.getByRole("link", { name: "Check the latest warnings" })
      ).toHaveAttribute("href", expect.stringMatching(ALERTS_PAGE));
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it("does not say so on arrival when a stored list is past the start", async () => {
      vi.setSystemTime(Date.parse(AS_OF) + 20_000);
      const later = [
        {
          ...WARNING,
          group: "Flood",
          starts: "2026-12-23T12:15:10Z",
        },
      ];
      ask.mockResolvedValueOnce(Response.json({ ...EMPTY, later }));
      ask.mockResolvedValueOnce(Response.json(forecast()));
      render(await Home());
      expect(screen.queryByText(NOT_YET)).toBeNull();
      expect(screen.queryByText(NO_WARNINGS)).toBeNull();
      expect(screen.getByText(DUE)).toBeVisible();
    });

    it.each([302, 307])("refuses a %i answer", async (status) => {
      const headers = { location: "https://elsewhere.example.test/" };
      ask.mockImplementation(
        async () => new Response(null, { headers, status })
      );
      render(await Home());
      expect(screen.getByText(NO_FEED)).toBeVisible();
      expect(screen.getByText(NO_FORECAST)).toBeVisible();
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it("gives an outlook no colour and nothing to do, also an extreme one", async () => {
      const outlook = {
        ...WARNING,
        colour: null as string | null,
        product: "Outlook",
        severity: "Extreme",
      };
      const warning = {
        ...WARNING,
        colour: "yellow",
        headline: "Wind warning",
        identifier: "sample/2",
        product: "Warning",
        severity: "Moderate",
      };
      const groups = [{ name: "Flood", alerts: [outlook] }];
      ask.mockResolvedValueOnce(
        Response.json({ ...EMPTY, activeCount: 1, groups })
      );
      ask.mockResolvedValueOnce(Response.json(forecast()));
      const { rerender } = render(await Home());
      expect(screen.getByText("Outlook")).toBeVisible();
      expect(screen.queryByText(LEVEL_WORDS)).toBeNull();
      groups.push({ name: "Wind", alerts: [warning] });
      ask.mockResolvedValueOnce(
        Response.json({ ...EMPTY, activeCount: 2, groups })
      );
      ask.mockResolvedValueOnce(Response.json(forecast()));
      rerender(await Home());
      expect(screen.getByText("Yellow · Be aware")).toBeVisible();
    });

    it("says that a period has ended, not that the warning has", async () => {
      // Its own moment: the page's clock goes on for every page read at one moment.
      vi.setSystemTime(Date.parse(AS_OF) - 1000);
      const ending = { ...WARNING, expires: "2026-12-23T12:16:00Z" };
      const groups = [{ name: "Flood", alerts: [ending] }];
      ask.mockResolvedValueOnce(
        Response.json({ ...EMPTY, activeCount: 1, groups })
      );
      ask.mockResolvedValueOnce(Response.json(forecast()));
      render(await Home());
      expect(screen.getByText(WARNING.headline)).toBeVisible();
      await advance(61_000);
      expect(screen.queryByText(WARNING.headline)).toBeNull();
      expect(screen.getByText("This period has ended.")).toBeVisible();
      expect(
        screen.getByRole("link", { name: "Check the latest warnings" })
      ).toHaveAttribute("href", expect.stringMatching(ALERTS_PAGE));
      expect(screen.queryByText(NO_WARNINGS)).toBeNull();
    });

    it.each([{}, { ...EMPTY, activeCount: 1 }])(
      "rejects an incomplete warning read %j",
      async (body) => {
        ask.mockResolvedValueOnce(Response.json(body));
        ask.mockResolvedValueOnce(Response.json(forecast()));
        render(await Home());
        expect(screen.getByText(NO_FEED)).toBeVisible();
        expect(screen.queryByText(NO_WARNINGS)).toBeNull();
        expect(screen.getByText(SUMMARY)).toBeVisible();
      }
    );

    it("rejects a partial response and a forecast that starts later", async () => {
      ask.mockResolvedValueOnce(Response.json(EMPTY, { status: 206 }));
      const future = { ...PERIOD, valid_from: WARNING.expires };
      ask.mockResolvedValueOnce(Response.json(forecast(future)));
      render(await Home());
      expect(screen.getByText(NO_FEED)).toBeVisible();
      expect(screen.queryByText(NO_WARNINGS)).toBeNull();
      expect(screen.getByText(NO_FORECAST)).toBeVisible();
      expect(screen.queryByText(SUMMARY)).toBeNull();
    });

    it("links to both public pages when both reads fail", async () => {
      ask.mockRejectedValueOnce(new Error("timeout"));
      ask.mockResolvedValueOnce(new Response(null, { status: 503 }));
      render(await Home());
      expect(screen.getByText(NO_FEED)).toBeVisible();
      expect(screen.getByText(NO_FORECAST)).toBeVisible();
      expect(screen.queryByText(NO_WARNINGS)).toBeNull();
      expect(
        screen.getByRole("link", { name: "Check warnings" })
      ).toHaveAttribute("href", expect.stringMatching(ALERTS_PAGE));
      expect(
        screen.getByRole("link", { name: "Check the forecast" })
      ).toBeVisible();
    });

    it("hides an expired forecast on arrival and as the page ages", async () => {
      ask.mockResolvedValueOnce(Response.json(EMPTY));
      const ending = { ...PERIOD, valid_to: "2026-12-23T12:16:00Z" };
      ask.mockResolvedValueOnce(Response.json(forecast(ending)));
      const { rerender } = render(await Home());
      expect(screen.getByText(SUMMARY)).toBeVisible();
      await advance(60_000);
      expect(screen.getByText(EXPIRED)).toBeVisible();
      expect(screen.queryByText(SUMMARY)).toBeNull();
      expect(ask).toHaveBeenCalledTimes(2);
      ask.mockResolvedValueOnce(Response.json(EMPTY));
      ask.mockResolvedValueOnce(
        Response.json(forecast({ ...PERIOD, valid_to: AS_OF }))
      );
      rerender(await Home());
      expect(screen.getByText(EXPIRED)).toBeVisible();
      expect(screen.queryByText(SUMMARY)).toBeNull();
    });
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
        pointName: "Herbert A. Blaize Airport (Carriacou)",
        runTime: "2026-12-19T06:00:00Z",
      },
      summary: null,
      tafs: [],
      warnings: [],
    });
    render(await Home());
    expect(
      screen.getByText("Ready Org · Herbert A. Blaize Airport (Carriacou)")
    ).toBeInTheDocument();
  });
});
