import type { CarparkVisitorView } from "@barrelsgd/api-client";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CarParkStatus } from "@/components/car-park-status";

const API = "https://api.example.test";
const REFRESH_MS = 120_000;
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "https://api.example.test" },
}));

const PUBLIC_LOT: CarparkVisitorView = {
  level: "nearly_full",
  name: "Public car park",
  place: "North-east of the terminal",
  recorded_at: "2027-01-20T18:05:00Z",
  space_count: 200,
};

const fetchMock = vi.fn<(request: Request) => Promise<Response>>();

function answer(status: number, body: unknown) {
  fetchMock.mockImplementation(async () => Response.json(body, { status }));
}

beforeEach(() => {
  fetchMock.mockReset();
  reportError.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CarParkStatus", () => {
  it("shows how full each car park is and when staff looked, in Grenada time", async () => {
    answer(200, { car_parks: [PUBLIC_LOT] });
    render(<CarParkStatus />);
    expect(await screen.findByText("Nearly full")).toBeInTheDocument();
    expect(screen.getByText("Public car park")).toBeInTheDocument();
    expect(screen.getByText("Checked at 2:05 pm")).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]?.[0].url).toBe(
      `${API}/api/v1/carpark/public/mbia/car-parks`
    );
  });

  it("says not known when nobody looked recently", async () => {
    answer(200, {
      car_parks: [{ ...PUBLIC_LOT, level: null, recorded_at: null }],
    });
    render(<CarParkStatus />);
    expect(await screen.findByText("Not known")).toBeInTheDocument();
    expect(screen.getByText("No recent check")).toBeInTheDocument();
  });

  it("shows nothing and reports nothing while the product is off", async () => {
    answer(404, { detail: "Not found" });
    const { container } = render(<CarParkStatus />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(container).toBeEmptyDOMElement();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("takes the old answer away when a refresh fails, and reports it once", async () => {
    vi.useFakeTimers();
    answer(200, { car_parks: [PUBLIC_LOT] });
    const { container } = render(<CarParkStatus />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Nearly full")).toBeInTheDocument();
    answer(500, { detail: "down" });
    await act(() => vi.advanceTimersByTimeAsync(2 * REFRESH_MS));
    expect(container).toBeEmptyDOMElement();
    expect(reportError).toHaveBeenCalledTimes(1);
    answer(200, { car_parks: [{ ...PUBLIC_LOT, level: "full" }] });
    await act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
    expect(screen.getByText("Full")).toBeInTheDocument();
  });

  it("takes an answer of hours ago away while it asks again", async () => {
    vi.useFakeTimers();
    answer(200, { car_parks: [PUBLIC_LOT] });
    const { container } = render(<CarParkStatus />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Nearly full")).toBeInTheDocument();
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    // A sleeping phone runs no timers; only its clock moves on.
    vi.setSystemTime(Date.now() + 5 * 60 * REFRESH_MS);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(container).toBeEmptyDOMElement();
  });

  it("does not let a slow answer replace a newer one", async () => {
    vi.useFakeTimers();
    let answerOld: ((response: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          answerOld = resolve;
        })
    );
    render(<CarParkStatus />);
    answer(200, { car_parks: [{ ...PUBLIC_LOT, level: "full" }] });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Full")).toBeInTheDocument();
    answerOld?.(Response.json({ car_parks: [PUBLIC_LOT] }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Full")).toBeInTheDocument();
  });
});
