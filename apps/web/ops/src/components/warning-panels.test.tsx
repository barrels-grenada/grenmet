import type { PublicWarning, PublicWarningLater } from "@barrelsgd/api-client";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NowView } from "@/components/now-view";
import { WALL_LIMIT } from "@/components/warning-panels";
import type { ScreenPicture } from "@/lib/picture";
import type { PublicWarningsRead } from "@/lib/public-warnings";

const AS_OF = "2026-12-24T16:00:00Z";
const NONE = "No public weather warnings in effect";
const NO_REAL_WARNING =
  /No public weather warning(s in effect| is in effect yet)/u;
const LEVEL_COLOUR = /gm-warning-/u;
const WALL_TEXT = /text-[34]xl/u;

const flood: PublicWarning = {
  identifier: "test:flood 1",
  event: "Flood Warning",
  headline: "Flood Warning for Grenada",
  areas: ["Grenada", "Carriacou"],
  expires: "2026-12-24T22:00:00Z",
  severity: "Severe",
  status: "Actual",
};
const wind: PublicWarningLater = {
  ...flood,
  identifier: "test-wind",
  areas: [],
  event: "High Wind Warning",
  expires: null,
  group: "Wind",
  severity: "Moderate",
  starts: "2026-12-25T10:00:00Z",
};

const read = (
  overrides: Partial<Extract<PublicWarningsRead, { status: "ok" }>> = {}
): PublicWarningsRead => ({
  asOf: AS_OF,
  inEffect: [],
  later: [],
  practice: 0,
  status: "ok",
  judgedAt: Date.parse(AS_OF),
  ...overrides,
});

const picture = (public_warnings?: PublicWarningsRead): ScreenPicture => ({
  organisation_id: "00000000-0000-4000-8000-000000000001",
  generated_at: AS_OF,
  public_warnings,
  sections: [{ key: "aviationmet", enabled: true, items: [] }],
});

const show = (warnings?: PublicWarningsRead, wall = false) =>
  render(
    <NowView
      initialPicture={picture(warnings)}
      org="gaa"
      pollMs={1000}
      publicSite="https://weather.example.test/"
      wall={wall}
    />
  );
const panel = () =>
  screen.getByRole("region", { name: "Public weather warnings" });
const answers = (...reads: (PublicWarningsRead | undefined)[]) => {
  const fetchMock = vi.fn();
  for (const one of reads) {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(picture(one)), { status: 200 })
    );
  }
  vi.stubGlobal("fetch", fetchMock);
};
const poll = () => act(() => vi.advanceTimersByTimeAsync(1000));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T16:00:10Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("aviation warnings on the Now view", () => {
  it.each([
    ["the picture has no aviation part", { sections: [] }],
    ["nobody knows how old the picture is", { generated_at: "not a time" }],
  ])("never say that there are none when %s", (_, overrides) => {
    render(
      <NowView initialPicture={{ ...picture(), ...overrides }} org="gaa" />
    );
    const aviation = screen.getByRole("region", { name: "Aviation warnings" });
    expect(aviation).toHaveTextContent(
      "Aviation warnings cannot be read right now. This does not mean that there are none."
    );
    expect(aviation).not.toHaveTextContent("No active");
    expect(aviation).not.toHaveTextContent("None was active");
  });
});

describe("public weather warnings on the Now view", () => {
  it.each([false, true])(
    "stand beside the aviation warnings, each under its own name (wall %s)",
    (wall) => {
      show(read({ inEffect: [flood] }), wall);
      const aviation = screen.getByRole("region", {
        name: "Aviation warnings",
      });
      expect(aviation).toHaveTextContent("No active aviation warnings");
      expect(aviation).not.toHaveTextContent("Flood");
      expect(
        within(panel()).getByRole("list", { name: "In effect" })
      ).toHaveTextContent("Flood Warning");
    }
  );

  it.each([false, true])(
    "say level, area and end in Grenada time (wall %s)",
    (wall) => {
      show(read({ inEffect: [flood] }), wall);
      expect(within(panel()).getByText("Orange · Be prepared")).toHaveClass(
        "bg-gm-warning-amber-bg"
      );
      expect(panel()).toHaveTextContent("Grenada, Carriacou");
      expect(panel()).toHaveTextContent("Until Thu 24 Dec, 18:00");
    }
  );

  it("name one that starts later apart from those in effect", () => {
    show(read({ later: [wind] }));
    expect(screen.queryByRole("list", { name: "In effect" })).toBeNull();
    const later = within(panel()).getByRole("list", { name: "Starts later" });
    expect(later).toHaveTextContent(
      "Starts Fri 25 Dec, 06:00, until further notice"
    );
    expect(later).toHaveTextContent("Grenada, Carriacou and Petite Martinique");
    expect(panel()).toHaveTextContent(
      "No public weather warning is in effect yet"
    );
  });

  it("link to the public page on the desk, and have no link on the wall", () => {
    const { unmount } = show(read({ inEffect: [flood] }));
    expect(within(panel()).getByRole("link")).toHaveAttribute(
      "href",
      "https://weather.example.test/alerts/test%3Aflood%201"
    );
    unmount();
    show(read({ inEffect: [flood] }), true);
    expect(within(panel()).queryByRole("link")).toBeNull();
  });

  it("say that there are none only after a good read", () => {
    show(read());
    expect(within(panel()).getByText(NONE)).toBeInTheDocument();
  });

  it.each([
    ["the read failed", { status: "unavailable" } as const],
    ["an older server sends none", undefined],
  ])("never say that there are none when %s", (_, warnings) => {
    for (const wall of [false, true]) {
      const { unmount } = show(warnings, wall);
      expect(panel()).not.toHaveTextContent(NO_REAL_WARNING);
      expect(panel()).toHaveTextContent(
        "Public warnings cannot be read right now. This does not mean that there are none."
      );
      expect(panel()).toHaveTextContent("weather.example.test");
      unmount();
    }
  });

  it("keep the last ones when a later read fails, and say so", async () => {
    answers({ status: "unavailable" });
    show(read({ inEffect: [flood] }));
    await poll();
    expect(panel()).toHaveTextContent(
      "Public warnings cannot be read right now. These were known at Thu 24 Dec, 12:00. There may be newer ones."
    );
    expect(
      within(panel()).getByRole("list", { name: "In effect when last read" })
    ).toHaveTextContent("Flood Warning");
    expect(
      within(panel()).queryByRole("list", { name: "In effect" })
    ).toBeNull();
    // The picture itself was read: only this panel is in doubt.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("do not stay empty and calm when a later read fails", async () => {
    answers({ status: "unavailable" });
    show(read());
    await poll();
    expect(panel()).not.toHaveTextContent(NO_REAL_WARNING);
    expect(panel()).toHaveTextContent(
      "None was known at Thu 24 Dec, 12:00. There may be one now."
    );
  });

  it("are in doubt too when the whole screen cannot refresh", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    show(read());
    await poll();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(panel()).not.toHaveTextContent(NO_REAL_WARNING);
  });

  it("are not in doubt because the aviation picture is old", () => {
    render(
      <NowView
        initialPicture={{
          ...picture(read({ inEffect: [flood] })),
          generated_at: "2026-12-24T15:00:00Z",
        }}
        org="gaa"
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(
      within(panel()).getByRole("list", { name: "In effect" })
    ).toHaveTextContent("Flood Warning");
  });

  it("say on the wall that one is in effect behind three worse ones to come", () => {
    const reds = [1, 2, 3].map((n) => ({
      ...wind,
      identifier: `test-red-${n}`,
      severity: "Extreme" as const,
    }));
    show(read({ inEffect: [flood], later: reds }), true);
    expect(
      within(panel()).getByRole("list", { name: "In effect" })
    ).toHaveTextContent("Flood Warning");
    expect(within(panel()).getAllByRole("listitem")).toHaveLength(WALL_LIMIT);
    expect(panel()).toHaveTextContent("1 more on weather.example.test");
    expect(panel()).not.toHaveTextContent("of them in effect");
  });

  it("are in doubt when the list on the screen is old by the browser's clock", () => {
    vi.setSystemTime(new Date("2026-12-24T16:05:01Z"));
    show(read({ inEffect: [flood] }));
    expect(panel()).toHaveTextContent(
      "Public warnings cannot be read right now."
    );
    expect(
      within(panel()).getByRole("list", { name: "In effect when last read" })
    ).toHaveTextContent("Flood Warning");
  });

  it("are not in doubt on a computer whose clock is two minutes fast", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined))
    );
    const server = Date.now();
    vi.setSystemTime(server + 120_000);
    render(
      <NowView
        initialPicture={picture(read())}
        initialReadAt={server}
        org="gaa"
        pollMs={1_000_000}
      />
    );
    await act(() => vi.advanceTimersByTimeAsync(55_000));
    expect(panel()).toHaveTextContent(NONE);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(panel()).not.toHaveTextContent(NO_REAL_WARNING);
  });

  it("take away a cancelled one and show its replacement with the next read", async () => {
    const replacement = { ...flood, identifier: "test-2", severity: "Extreme" };
    answers(
      read({ inEffect: [replacement as PublicWarning] }),
      read({ inEffect: [] })
    );
    show(read({ inEffect: [flood] }));
    await poll();
    expect(within(panel()).getAllByRole("listitem")).toHaveLength(1);
    expect(panel()).toHaveTextContent("Red · Take action now");
    await poll();
    expect(within(panel()).queryAllByRole("listitem")).toHaveLength(0);
    expect(panel()).toHaveTextContent(NONE);
  });

  it.each([false, true])(
    "name practice as practice, without a colour or a place in the list (wall %s)",
    (wall) => {
      show(read({ practice: 1 }), wall);
      expect(panel()).toHaveTextContent(NONE);
      expect(panel()).toHaveTextContent(
        "Practice only, not a real warning: 1 exercise or test"
      );
      expect(within(panel()).queryByRole("list")).toBeNull();
      expect(panel().innerHTML).not.toMatch(LEVEL_COLOUR);
    }
  );

  it("say on the wall how many more there are, because nobody can scroll it", () => {
    const many = Array.from({ length: WALL_LIMIT + 1 }, (_, index) => ({
      ...flood,
      identifier: `test-${index}`,
    }));
    const warnings = read({ inEffect: many, later: [wind] });
    const { unmount } = show(warnings, true);
    expect(within(panel()).getAllByRole("listitem")).toHaveLength(WALL_LIMIT);
    const more = within(panel()).getByText(
      "2 more on weather.example.test, 1 of them in effect"
    );
    // Above the list, so that no long list pushes it below the edge of the wall.
    expect(
      more.compareDocumentPosition(within(panel()).getByRole("list"))
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    unmount();
    show(warnings);
    expect(within(panel()).getAllByRole("listitem")).toHaveLength(
      WALL_LIMIT + 2
    );
  });

  it("have no text on the wall that is smaller than the wall's size", () => {
    show(read({ inEffect: [flood], later: [wind], practice: 1 }), true);
    for (const text of panel().querySelectorAll("p, h2, h3")) {
      expect(text.className).toMatch(WALL_TEXT);
    }
  });

  it("read the same on the server and in a browser of another zone", () => {
    const view = (
      <NowView
        initialPicture={picture(read({ inEffect: [flood], later: [wind] }))}
        initialReadAt={Date.now()}
        org="gaa"
      />
    );
    vi.stubEnv("TZ", "America/Grenada");
    const server = new DOMParser().parseFromString(
      renderToStaticMarkup(view),
      "text/html"
    );
    vi.stubEnv("TZ", "Pacific/Auckland");
    const { container } = render(view);
    expect(container.textContent).toBe(server.body.textContent);
  });
});

describe("long public warnings", () => {
  const area = "Low ground beside every river and gully ".repeat(8).trim();
  const event = "Flood Warning for rivers and gullies ".repeat(4).trim();

  it.each([false, true])(
    "are cut on the wall only, the areas at two lines (wall %s)",
    (wall) => {
      show(read({ inEffect: [{ ...flood, areas: [area], event }] }), wall);
      for (const [text, lines] of [
        [area, "line-clamp-2"],
        [event, "line-clamp-1"],
      ] as const) {
        const line = within(panel()).getByText(text).closest("p");
        expect(line?.classList.contains(lines)).toBe(wall);
      }
    }
  );

  it("leave the areas one line on the wall while the list cannot be read", async () => {
    answers({ status: "unavailable" });
    show(read({ inEffect: [{ ...flood, areas: [area] }] }), true);
    await poll();
    const line = within(panel()).getByText(area).closest("p");
    expect(line?.classList.contains("line-clamp-1")).toBe(true);
  });
});
