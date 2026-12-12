// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MyReports } from "@/components/my-reports";
import { JanitorSession, parseLogin } from "@/lib/session";
import { json, loginBody, ORIGIN, routeFetch } from "@/test/janitor-fetch";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const LIST = "GET /api/v1/janitorial/me/problems";
const RE_NONE = /You have not reported anything/u;
const RE_TRY = /Try again/u;
const RE_OFFLINE = /No connection/u;
const RE_WRONG = /Something went wrong/u;

const report = {
  id: "11111111-2222-4333-8444-555555555555",
  areaId: 8,
  areaCode: "a8",
  areaName: "Lobby",
  category: "spill",
  description: "Water on the floor",
  status: "open",
  reportedAt: "2026-12-10T10:00:00Z",
  resolvedAt: null,
  photos: [],
};

function session(): JanitorSession {
  const next = new JanitorSession({ origin: ORIGIN, storage: null });
  next.adopt(parseLogin(loginBody({})));
  return next;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("My reports", () => {
  it("lists reports with area, kind, words and whether it is sorted", async () => {
    routeFetch({
      [LIST]: () =>
        json(200, [
          report,
          {
            ...report,
            id: "21111111-2222-4333-8444-555555555555",
            areaName: "Washroom 1",
            category: "broken_fixture",
            description: "Tap leaks",
            status: "resolved",
            resolvedAt: "2026-12-10T12:00:00Z",
          },
        ]),
    });
    render(<MyReports onClose={() => undefined} session={session()} />);
    expect(await screen.findByText("Lobby")).toBeInTheDocument();
    expect(screen.getByText("Spill or mess")).toBeInTheDocument();
    expect(screen.getByText("Water on the floor")).toBeInTheDocument();
    expect(screen.getByText("Sent")).toBeInTheDocument();
    expect(screen.getByText("Something broken")).toBeInTheDocument();
    expect(screen.getByText("Sorted")).toBeInTheDocument();
  });

  it("says plainly when there are none", async () => {
    routeFetch({ [LIST]: () => json(200, []) });
    render(<MyReports onClose={() => undefined} session={session()} />);
    expect(await screen.findByText(RE_NONE)).toBeInTheDocument();
  });

  it("shows a failure with Try again, never sample data", async () => {
    let calls = 0;
    routeFetch({
      [LIST]: () => {
        calls += 1;
        return calls === 1 ? json(500, { detail: "x" }) : json(200, [report]);
      },
    });
    render(<MyReports onClose={() => undefined} session={session()} />);
    expect(await screen.findByText(RE_WRONG)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Lobby")).toBeInTheDocument();
    expect(screen.queryByText(RE_TRY)).toBeNull();
    expect(screen.queryByText(RE_OFFLINE)).toBeNull();
  });

  it("treats an answer that fails the schema as a failure", async () => {
    routeFetch({ [LIST]: () => json(200, [{ id: 1 }]) });
    render(<MyReports onClose={() => undefined} session={session()} />);
    expect(await screen.findByText(RE_WRONG)).toBeInTheDocument();
  });

  it("closes", async () => {
    const onClose = vi.fn();
    routeFetch({ [LIST]: () => json(200, []) });
    render(<MyReports onClose={onClose} session={session()} />);
    await screen.findByText(RE_NONE);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onClose).toHaveBeenCalled();
  });
});
