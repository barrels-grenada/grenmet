// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoConnection, OfflineNotice } from "./no-connection";

const KEPT = /is kept on this phone/u;

function network(online: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("NoConnection", () => {
  it("says there is no internet and tries again when it is back", () => {
    const onRetry = vi.fn();
    network(false);
    render(<NoConnection app="Salesbus" onRetry={onRetry} />);
    screen.getByRole("heading", { name: "No connection" });
    expect(screen.queryByText(KEPT)).toBeNull();
    screen.getByRole("button", { name: "Try again" }).click();
    expect(onRetry).toHaveBeenCalledTimes(1);
    network(true);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("does not blame the phone's internet when only the answer is missing", () => {
    network(true);
    render(<NoConnection app="Salesbus" kept onRetry={vi.fn()} />);
    screen.getByRole("heading", { name: "No answer from Barrels" });
    screen.getByText(KEPT);
  });
});

describe("OfflineNotice", () => {
  it("shows only while there is no internet", () => {
    network(true);
    render(<OfflineNotice />);
    expect(screen.queryByRole("alert")).toBeNull();
    network(false);
    expect(screen.getByRole("alert")).toHaveTextContent("may be out of date");
    network(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
