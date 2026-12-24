// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CleanerWork } from "@/components/cleaner-work";
import {
  dropPendingLabel,
  keepLabelFromPath,
  takePendingLabel,
} from "@/lib/pending-label";
import { JanitorSession, parseLogin } from "@/lib/session";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/pwa-kit/components/barcode-camera", () => ({
  BarcodeCamera: () => null,
}));

const SETUP = "GET /api/v1/janitorial/me/photo-upload";
const START = "POST /api/v1/janitorial/me/visits";

describe("area label opened with the phone's camera", () => {
  beforeEach(() => window.sessionStorage.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps only a label address, once", () => {
    expect(keepLabelFromPath("/")).toBe(false);
    expect(keepLabelFromPath("/example-org")).toBe(false);
    expect(keepLabelFromPath("/a/v1.t1.sig")).toBe(true);
    expect(takePendingLabel()).toBe("v1.t1.sig");
    expect(takePendingLabel()).toBeNull();
    keepLabelFromPath("/a/v1.t2.sig");
    dropPendingLabel();
    expect(takePendingLabel()).toBeNull();
  });

  it("ignores a label that has waited more than five minutes", () => {
    const opened = new Date("2026-12-10T10:00:00Z");
    keepLabelFromPath("/a/v1.t1.sig", opened);
    expect(takePendingLabel(new Date("2026-12-10T10:06:00Z"))).toBeNull();
    keepLabelFromPath("/a/v1.t1.sig", opened);
    expect(takePendingLabel(new Date("2026-12-10T10:04:00Z"))).toBe(
      "v1.t1.sig"
    );
    window.sessionStorage.setItem("janitor.label", "not json");
    expect(takePendingLabel()).toBeNull();
  });

  it("starts the visit once Today has loaded, and not again", async () => {
    keepLabelFromPath("/a/v1.t1.sig");
    const spy = routeFetch({
      "GET /api/v1/janitorial/me/shift-assignments": () => json(200, []),
      "GET /api/v1/janitorial/me/visits": () => json(200, []),
      [SETUP]: () => json(200, { ready: false, organisationId: null }),
      [START]: () =>
        json(201, {
          id: "11111111-2222-4333-8444-555555555555",
          areaId: 7,
          areaCode: "a7",
          areaName: "Washroom 1",
          shiftAssignmentId: "99999999-2222-4333-8444-555555555555",
          startedAt: "2026-12-10T10:00:00Z",
          completedAt: null,
        }),
    });
    const session = new JanitorSession({ origin: ORIGIN, storage: null });
    session.adopt(parseLogin(loginBody({})));
    // A label waits while another tab is open: its screen would be hidden there.
    const view = render(<CleanerWork session={session} tab="me" />);
    await waitFor(() => expect(countCalls(spy, SETUP)).toBe(1));
    view.rerender(<CleanerWork session={session} tab="reports" />);
    expect(countCalls(spy, START)).toBe(0);
    view.rerender(<CleanerWork session={session} tab="today" />);
    expect(
      await screen.findByRole("heading", { name: "You are in Washroom 1" })
    ).toBeInTheDocument();
    expect(countCalls(spy, START)).toBe(1);
    expect(takePendingLabel()).toBeNull();
  });
});
