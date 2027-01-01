import { timeoutSignal } from "@barrelsgd/admin-kit/lib/timeout-signal";
import type { OpsPicture } from "@barrelsgd/api-client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IncidentList, NowView, ShiftTimeline } from "@/components/now-view";
import { formatTime } from "@/lib/picture";

function picture(overrides: Partial<OpsPicture> = {}): OpsPicture {
  return {
    organisation_id: "00000000-0000-4000-8000-000000000001",
    generated_at: "2026-12-16T12:00:00Z",
    sections: [
      { key: "aviationmet", enabled: true, items: [] },
      { key: "incidents", enabled: true, items: [] },
      { key: "opslog", enabled: false, items: [] },
    ],
    ...overrides,
  };
}

const warning = {
  id: "w1",
  title: "Aerodrome warning: thunderstorm",
  severity: "warning",
  occurred_at: "2026-12-16T11:55:00Z",
  valid_until: null,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-16T12:00:30Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const EXIT_WALL = /Exit wall screen/u;
const UPDATED = /^Updated /u;
const SMITH = /J\. Smith/u;

describe("NowView", () => {
  it("limits the all-clear to aviation and marks a disabled section", () => {
    render(<NowView initialPicture={picture()} org="gaa" />);
    expect(screen.getByText("No active aviation warnings")).toBeInTheDocument();
    expect(screen.getByText("Not switched on")).toBeInTheDocument();
  });

  it.each([false, true])("names the disabled feed (wall %s)", (wall) => {
    const initial = picture({
      sections: [{ key: "aviationmet", enabled: false, items: [] }],
    });
    render(<NowView initialPicture={initial} org="gaa" wall={wall} />);
    expect(
      screen.getByText(
        "Aviation warnings are not switched on for this organisation."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("No active aviation warnings")).toBeNull();
  });

  it.each([false, true])("labels aviation warnings (wall %s)", (wall) => {
    const initial = picture({
      sections: [
        { key: "aviationmet", enabled: true, items: [warning] },
        { key: "incidents", enabled: true, items: [] },
        { key: "opslog", enabled: true, items: [] },
      ],
    });
    render(<NowView initialPicture={initial} org="gaa" wall={wall} />);
    expect(
      screen.getByRole("list", { name: "Active aviation warnings" })
    ).toHaveTextContent("Aerodrome warning: thunderstorm");
  });

  it.each([false, true])(
    "renders the same Grenada times on server and client (wall %s)",
    (wall) => {
      const initial = picture({
        sections: [{ key: "aviationmet", enabled: true, items: [warning] }],
      });
      const view = (
        <NowView
          initialPicture={initial}
          initialReadAt={Date.now()}
          org="gaa"
          wall={wall}
        />
      );
      vi.stubEnv("TZ", "Europe/London");
      const server = new DOMParser().parseFromString(
        renderToStaticMarkup(view),
        "text/html"
      );
      vi.stubEnv("TZ", "Pacific/Auckland");
      // Hydration can cross the minute boundary.
      vi.setSystemTime(Date.now() + 31_000);
      const { container } = render(view);
      expect(container.textContent).toBe(server.body.textContent);
      expect(screen.getByText("Updated 08:00")).toBeInTheDocument();
      expect(screen.getByText("warning, issued 07:55")).toBeInTheDocument();
    }
  );

  it("picks up a new warning on the next poll", async () => {
    const next = picture({
      sections: [
        { key: "aviationmet", enabled: true, items: [warning] },
        { key: "incidents", enabled: true, items: [] },
        { key: "opslog", enabled: true, items: [] },
      ],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(next), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<NowView initialPicture={picture()} org="gaa" pollMs={1000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/picture/gaa", {
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
    expect(
      screen.getByText("Aerodrome warning: thunderstorm")
    ).toBeInTheDocument();
  });

  it("keeps the last picture and says so when a refresh fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    render(<NowView initialPicture={picture()} org="gaa" pollMs={1000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not refresh, showing the picture from"
    );
    // The last picture had none, but nobody knows whether that is still true.
    expect(screen.queryByText("No active aviation warnings")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Aviation warnings" })
    ).toHaveTextContent(
      "Aviation warnings cannot be read right now. None was active at 08:00. There may be one now."
    );
  });

  it("marks the picture stale after 60 s without a good answer, even if no poll fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined))
    );
    render(<NowView initialPicture={picture()} org="gaa" pollMs={1000} />);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(66_000);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not refresh, showing the picture from"
    );
  });

  it("wall mode shows only a count for the ops log, desk mode shows the text", () => {
    const entry = (id: string) => ({
      id,
      title: "Spoke to J. Smith about the gate",
      severity: "info",
      occurred_at: "2026-12-16T11:00:00Z",
      valid_until: null,
    });
    const initial = picture({
      sections: [
        { key: "aviationmet", enabled: true, items: [] },
        { key: "opslog", enabled: true, items: [entry("a"), entry("b")] },
      ],
    });
    const { unmount } = render(
      <NowView initialPicture={initial} org="gaa" wall />
    );
    expect(screen.getByText("2 entries")).toBeInTheDocument();
    expect(screen.queryByText(SMITH)).toBeNull();
    unmount();
    render(<NowView initialPicture={initial} org="gaa" />);
    expect(screen.getAllByText(SMITH)).toHaveLength(2);
  });

  it("marks a picture the API generated long ago as stale even when it just arrived", () => {
    vi.setSystemTime(new Date("2026-12-16T12:20:00Z"));
    render(<NowView initialPicture={picture()} org="gaa" />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("checks staleness at once when the page becomes visible again", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined))
    );
    render(<NowView initialPicture={picture()} org="gaa" pollMs={1_000_000} />);
    expect(screen.queryByRole("alert")).toBeNull();
    // The device slept: time jumped but no timer ran.
    vi.setSystemTime(Date.now() + 120_000);
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("does not call the first picture old on a computer two minutes fast", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined))
    );
    const server = Date.now();
    vi.setSystemTime(server + 120_000);
    render(
      <NowView
        initialPicture={picture()}
        initialReadAt={server}
        org="gaa"
        pollMs={1_000_000}
      />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(55_000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    // The words keep the server's time.
    expect(screen.getByText("Updated 08:00")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("falls back to an AbortController when AbortSignal.timeout is missing", () => {
    vi.stubGlobal("AbortSignal", {});
    const { signal } = timeoutSignal(1000);
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(signal.aborted).toBe(true);
  });

  it("clears the fallback timer so a settled fetch is never aborted later", () => {
    vi.stubGlobal("AbortSignal", {});
    const { clear, signal } = timeoutSignal(1000);
    clear();
    vi.advanceTimersByTime(2000);
    expect(signal.aborted).toBe(false);
  });

  it("flags a missing or unreadable generated_at as stale", () => {
    render(
      <NowView
        initialPicture={picture({ generated_at: "not a time" })}
        org="gaa"
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("an unknown time");
  });

  it("flags a generated_at more than a minute in the future as stale", () => {
    render(
      <NowView
        initialPicture={picture({ generated_at: "2026-12-16T12:05:00Z" })}
        org="gaa"
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("names the generated_at time, not the arrival time, when the data is old", () => {
    vi.setSystemTime(new Date("2026-12-16T12:20:00Z"));
    render(<NowView initialPicture={picture()} org="gaa" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      formatTime("2026-12-16T12:00:00Z")
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(
      formatTime("2026-12-16T12:20:00Z")
    );
  });

  it("wall mode uses large type and hides the forms", () => {
    render(
      <NowView
        choices={{ categories: [], logs: [{ id: "l", name: "Log" }] }}
        initialPicture={picture()}
        org="gaa"
        wall
      />
    );
    expect(screen.queryByRole("region", { name: "Quick actions" })).toBeNull();
    expect(screen.getByText("No active aviation warnings")).toHaveClass(
      "text-3xl"
    );
    expect(screen.getByRole("link", { name: EXIT_WALL })).toHaveAttribute(
      "href",
      "/gaa"
    );
  });

  it("desk mode offers the wall screen link and keeps the forms", () => {
    render(
      <NowView
        choices={{ categories: [], logs: [{ id: "l", name: "Log" }] }}
        initialPicture={picture()}
        org="gaa"
      />
    );
    expect(screen.getByRole("link", { name: "Wall screen" })).toHaveAttribute(
      "href",
      "/gaa?wall=1"
    );
    for (const name of ["Incidents", "Ops log", "Wall screen"]) {
      expect(screen.getByRole("link", { name })).toHaveClass("max-lg:min-h-11");
    }
    expect(
      screen.getByRole("region", { name: "Quick actions" })
    ).toBeInTheDocument();
  });

  it("wall mode shows when the picture was last read and keeps polling", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(picture()), { status: 200 })
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<NowView initialPicture={picture()} org="gaa" pollMs={1000} wall />);
    expect(screen.getByText(UPDATED)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/picture/gaa?wall=1",
      expect.anything()
    );
  });
});

const incident = {
  id: "inc-1",
  title: "Baggage belt 2 stopped",
  severity: "severe",
  occurred_at: "2026-12-16T11:48:00Z",
  valid_until: null,
};
const older = {
  ...incident,
  id: "inc-2",
  title: "Bird activity",
  severity: "minor",
  occurred_at: "2026-12-16T08:15:00Z",
};

describe("desk sections", () => {
  it("lists incidents newest first, linked, with the severity written out", () => {
    render(<IncidentList items={[older, incident]} org="gaa" />);
    const links = screen.getAllByRole("link");
    expect(links[0]).toHaveTextContent("Baggage belt 2 stopped");
    expect(links[0]).toHaveAttribute("href", "/gaa/incidents/inc-1");
    expect(screen.getByText("severe")).toBeInTheDocument();
    expect(screen.getByText("minor")).toBeInTheDocument();
  });

  it("shows the incident place and checklist progress, including zero done", () => {
    render(
      <IncidentList
        items={[
          {
            ...incident,
            location: " Apron 2 ",
            checks_done: 0,
            checks_total: 4,
          },
        ]}
        org="gaa"
      />
    );
    expect(
      screen.getByText("Apron 2 · 0 of 4 checks done", { exact: false })
    ).toBeInTheDocument();
  });

  it("shows the place when checklist progress is unavailable", () => {
    render(
      <IncidentList
        items={[{ ...incident, location: "Apron 2", checks_total: 4 }]}
        org="gaa"
      />
    );
    expect(screen.getByText("Apron 2", { exact: false })).toBeInTheDocument();
    expect(screen.queryByText("checks done", { exact: false })).toBeNull();
  });

  it("draws the ops log as a timeline linking to each entry", () => {
    const entry = { ...incident, id: "e/1", title: "Shift handover signed" };
    render(<ShiftTimeline items={[entry]} org="gaa" />);
    expect(screen.getByRole("list")).toHaveTextContent("Shift handover signed");
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/gaa/log/entries/e%2F1"
    );
  });

  it("shows the counts, and no links on the wall", () => {
    const initial = picture({
      sections: [
        { key: "aviationmet", enabled: true, items: [] },
        { key: "incidents", enabled: true, items: [incident, older] },
        { key: "opslog", enabled: true, items: [] },
      ],
    });
    const { unmount } = render(<NowView initialPicture={initial} org="gaa" />);
    expect(screen.getByText("2 open")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Baggage belt 2 stopped" })
    ).toBeInTheDocument();
    unmount();
    render(<NowView initialPicture={initial} org="gaa" wall />);
    expect(
      screen.queryByRole("link", { name: "Baggage belt 2 stopped" })
    ).toBeNull();
    expect(screen.getByText("Baggage belt 2 stopped")).toBeInTheDocument();
  });
});

describe("two reads under way at once", () => {
  const calm = picture();
  const warned = picture({
    sections: [{ key: "aviationmet", enabled: true, items: [warning] }],
  });
  /** Reads that answer when the test says so. */
  const held = () => {
    const reads: {
      answer: (body: OpsPicture) => void;
      fail: () => void;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve, reject) => {
            reads.push({
              answer: (body) =>
                resolve(new Response(JSON.stringify(body), { status: 200 })),
              fail: () => reject(new Error("offline")),
            });
          })
      )
    );
    return reads;
  };
  const settle = (act_: () => void) =>
    act(async () => {
      act_();
      await vi.advanceTimersByTimeAsync(0);
    });
  const twoReads = async () => {
    const reads = held();
    render(<NowView initialPicture={calm} org="gaa" pollMs={1000} />);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(reads).toHaveLength(2);
    return reads;
  };

  it.each([
    ["last", [1, 0]],
    ["first", [0, 1]],
  ])(
    "keep a new warning when the older, empty answer comes %s",
    async (_, order) => {
      const reads = await twoReads();
      const bodies = [calm, warned];
      for (const turn of order) {
        await settle(() => reads[turn]?.answer(bodies[turn] ?? calm));
      }
      expect(screen.getByText(warning.title)).toBeInTheDocument();
    }
  );

  it("drop the earlier answer whole when a later read has failed", async () => {
    const reads = await twoReads();
    await settle(() => reads[1]?.fail());
    await settle(() =>
      reads[0]?.answer(
        picture({
          generated_at: "2026-12-16T12:00:20Z",
          sections: warned.sections,
        })
      )
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(warning.title)).not.toBeInTheDocument();
  });

  it("do not call a fresh screen stale when the older read fails after", async () => {
    const reads = await twoReads();
    await settle(() => reads[1]?.answer(warned));
    await settle(() => reads[0]?.fail());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("a picture dated in the future", () => {
  it("never says what was active at a time that has not come", () => {
    render(
      <NowView
        initialPicture={picture({ generated_at: "2026-12-16T12:05:00Z" })}
        org="gaa"
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("an unknown time");
    const aviation = screen.getByRole("region", { name: "Aviation warnings" });
    expect(aviation).toHaveTextContent(
      "This does not mean that there are none."
    );
    expect(aviation).not.toHaveTextContent("None was active");
  });
});

describe("answers that hold older news", () => {
  const fresh = picture({
    generated_at: "2026-12-16T12:00:20Z",
    sections: [{ key: "aviationmet", enabled: true, items: [warning] }],
  });
  const cached = picture({ generated_at: "2026-12-16T12:00:05Z" });

  it("never replace a newer picture, though a later read brought it", async () => {
    const answers: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answers.push(resolve);
          })
      )
    );
    render(<NowView initialPicture={picture()} org="gaa" pollMs={1000} />);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    for (const [turn, body] of [fresh, cached].entries()) {
      await act(async () => {
        answers[turn]?.(new Response(JSON.stringify(body), { status: 200 }));
        await vi.advanceTimersByTimeAsync(0);
      });
    }
    expect(screen.getByText(warning.title)).toBeInTheDocument();
  });
});

describe("what is said about the past", () => {
  it("names when the picture was made, not when it arrived", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    render(
      <NowView
        initialPicture={picture({ generated_at: "2026-12-16T11:57:00Z" })}
        org="gaa"
        pollMs={1000}
      />
    );
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByRole("alert")).toHaveTextContent(
      formatTime("2026-12-16T11:57:00Z")
    );
    expect(
      screen.getByRole("region", { name: "Aviation warnings" })
    ).toHaveTextContent(
      `None was active at ${formatTime("2026-12-16T11:57:00Z")}`
    );
  });
});
