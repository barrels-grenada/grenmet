import { act, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const MINUTE = 60_000;
// 9:05 am in Grenada.
const READ_AT = Date.parse("2026-12-23T13:05:00Z");
const LINE =
  "This page was read at 9:05 am. The weather may have changed since.";
const ONLY_THE_WARNING = /^It may no longer reflect conditions at TGPY\.$/u;
const ask = vi.fn<typeof fetch>();
let ObservationAge: typeof import("@/components/observation-age").ObservationAge;
let PageAge: typeof import("@/components/page-age").PageAge;

function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** Only the computer's clock moves: it slept, or somebody set the clock. */
function moveClock(ms: number) {
  vi.setSystemTime(Date.now() + ms);
}

function page(readAt = READ_AT) {
  return (
    <>
      <ObservationAge
        icao="TGPY"
        observedAt={new Date(READ_AT - 6 * MINUTE).toISOString()}
        readAt={readAt}
      />
      <PageAge readAt={readAt} />
    </>
  );
}

describe("an open weather page", () => {
  beforeEach(async () => {
    // The page clock remembers the pages it has shown: start with an empty one.
    vi.resetModules();
    ({ ObservationAge } = await import("@/components/observation-age"));
    ({ PageAge } = await import("@/components/page-age"));
    vi.useFakeTimers();
    vi.setSystemTime(READ_AT);
    vi.stubGlobal("fetch", ask);
    ask.mockClear();
    router.refresh.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("counts on, says when it was read after five minutes, and asks nothing", () => {
    render(page());
    expect(screen.getByText("Observed 6 min ago.")).toBeInTheDocument();
    wait(5 * MINUTE);
    expect(screen.getByText("Observed 11 min ago.")).toBeInTheDocument();
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    wait(1000);
    expect(screen.getByText(LINE)).toBeInTheDocument();
    wait(60 * MINUTE);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(router.refresh).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("is right at once on return to the tab", () => {
    render(page());
    moveClock(20 * MINUTE);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(screen.getByText("Observed 26 min ago.")).toBeInTheDocument();
    expect(screen.getByText(LINE)).toBeInTheDocument();
  });

  it("is right within a second after the computer slept", () => {
    render(page());
    moveClock(20 * MINUTE);
    wait(1000);
    expect(screen.getByText("Observed 26 min ago.")).toBeInTheDocument();
    expect(screen.getByText(LINE)).toBeInTheDocument();
  });

  it("keeps the age of a page that the router shows again", () => {
    render(page()).unmount();
    wait(20 * MINUTE);
    render(page());
    expect(screen.getByText("Observed 26 min ago.")).toBeInTheDocument();
    expect(screen.getByText(LINE)).toBeInTheDocument();
  });

  it("does not get younger when the clock is set back", () => {
    render(page());
    wait(6 * MINUTE);
    expect(screen.getByText(LINE)).toBeInTheDocument();
    moveClock(-60 * MINUTE);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(screen.getByText("Observed 12 min ago.")).toBeInTheDocument();
    expect(screen.getByText(LINE)).toBeInTheDocument();
    wait(10 * MINUTE);
    expect(screen.getByText("Observed 22 min ago.")).toBeInTheDocument();
    // Asleep after that: the clock is still behind the first showing.
    moveClock(20 * MINUTE);
    wait(1000);
    expect(screen.getByText("Observed 42 min ago.")).toBeInTheDocument();
    expect(screen.getByText(LINE)).toBeInTheDocument();
  });

  it("takes a clock set forward for time passed, and stays there", () => {
    render(page());
    wait(MINUTE);
    moveClock(60 * MINUTE);
    wait(1000);
    expect(screen.getByText("Observed 1 h 7 min ago.")).toBeInTheDocument();
    expect(screen.getByText(LINE)).toBeInTheDocument();
    moveClock(-60 * MINUTE);
    wait(1000);
    expect(screen.getByText("Observed 1 h 7 min ago.")).toBeInTheDocument();
  });

  it("does not believe a computer whose clock is an hour ahead", () => {
    const readAt = READ_AT + 1;
    vi.setSystemTime(readAt + 60 * MINUTE);
    render(page(readAt));
    expect(screen.getByText("Observed 6 min ago.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is read aloud once and not again every minute", () => {
    render(page());
    const live = document.querySelector("[aria-live]");
    expect(live).toBeEmptyDOMElement();
    wait(5 * MINUTE + 1000);
    expect(live).toHaveTextContent(LINE);
    const changes = vi.fn();
    const observer = new MutationObserver(changes);
    observer.observe(live as Element, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    wait(10 * MINUTE);
    expect(observer.takeRecords()).toEqual([]);
    observer.disconnect();
    expect(changes).not.toHaveBeenCalled();
  });

  it("flags a report that becomes old on the open page, without repeating it", () => {
    render(page());
    wait(84 * MINUTE);
    expect(screen.queryByRole("alert")).toBeNull();
    wait(MINUTE);
    const alert = screen.getByRole("alert");
    expect(alert.parentElement).toHaveTextContent(
      "This report is 1 h 31 min ago. It may no longer reflect conditions at TGPY."
    );
    wait(MINUTE);
    expect(alert).toHaveTextContent(ONLY_THE_WARNING);
    expect(alert.parentElement).toHaveTextContent("1 h 32 min ago");
  });

  it("goes away when a new page arrives", () => {
    const { rerender } = render(page());
    wait(6 * MINUTE);
    expect(screen.getByText(LINE)).toBeInTheDocument();
    rerender(page(READ_AT + 6 * MINUTE));
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.getByText("Observed 12 min ago.")).toBeInTheDocument();
  });

  it("names the day once the page is from another one", () => {
    render(page());
    moveClock(24 * 60 * MINUTE);
    wait(1000);
    expect(
      screen.getByText(
        "This page was read at 9:05 am on Wed 23 Dec. The weather may have changed since."
      )
    ).toBeInTheDocument();
  });

  it("draws the server's age first, so the browser's text agrees", () => {
    moveClock(20 * MINUTE);
    expect(renderToString(page())).toContain("6 min ago");
  });
});
