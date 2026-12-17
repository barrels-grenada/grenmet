import type { OpsPicture } from "@barrelsgd/api-client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NowView } from "@/components/now-view";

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
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const EXIT_WALL = /Exit wall screen/u;
const UPDATED = /^Updated /u;

describe("NowView", () => {
  it("says there are no warnings, and marks a switched-off section", () => {
    render(<NowView initialPicture={picture()} org="gaa" />);
    expect(screen.getByText("No active warnings")).toBeInTheDocument();
    expect(screen.getByText("Not switched on")).toBeInTheDocument();
  });

  it("shows an active warning in the banner", () => {
    const initial = picture({
      sections: [
        { key: "aviationmet", enabled: true, items: [warning] },
        { key: "incidents", enabled: true, items: [] },
        { key: "opslog", enabled: true, items: [] },
      ],
    });
    render(<NowView initialPicture={initial} org="gaa" />);
    expect(
      screen.getByRole("list", { name: "Active warnings" })
    ).toHaveTextContent("Aerodrome warning: thunderstorm");
  });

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
    expect(screen.getByText("No active warnings")).toBeInTheDocument();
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
    expect(screen.getByText("No active warnings")).toHaveClass("text-3xl");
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
      "/api/picture/gaa",
      expect.anything()
    );
  });
});
