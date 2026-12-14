// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadScanList } from "@/organiser/analytics-api";
import { scanListFileName } from "@/organiser/analytics-format";
import { ReportPanel } from "@/organiser/report-panel";
import { OrganiserSession, parseLogin } from "@/organiser/session";
import { ANALYTICS } from "@/test/fixtures";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/organiser-fetch";

vi.mock("@/organiser/analytics-api", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/organiser/analytics-api")>();
  return { ...actual, downloadScanList: vi.fn(actual.downloadScanList) };
});

const ORGANISATION = "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d";
const EVENT_ID = ANALYTICS.event.id;
const EXPORT_ID = "5d6e7f80-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const BASE = `/api/v1/ticketing/org/events/${EVENT_ID}`;
const STREAM = `GET ${BASE}/scans/export`;
const START = `POST ${BASE}/scans/exports`;
const READ = `GET ${BASE}/scans/exports/${EXPORT_ID}`;
const LINK = "https://files.example.test/scans.csv?signature=abc";
const LARGE = { ...ANALYTICS, issued: 6000 };
const SAVE = "Save the scan list";
const WAITING = /Waiting for the server to start the scan list/u;

function view(
  status: "queued" | "building" | "ready" | "failed" | "expired",
  failure?: string
) {
  const ready = status === "ready";
  return {
    id: EXPORT_ID,
    event_id: EVENT_ID,
    status,
    failure: failure ?? null,
    requested_at: "2026-12-26T19:00:00Z",
    row_count: ready ? 6000 : null,
    expires_at: ready ? "2026-12-26T20:00:00Z" : null,
    download_url: ready ? LINK : null,
    download_url_expires_in: ready ? 300 : null,
  };
}

function session() {
  const value = new OrganiserSession({ origin: ORIGIN, storage: null });
  value.adopt(parseLogin(loginBody({})));
  return value;
}

function open(
  analytics = LARGE,
  onAnnounce: (text: string) => void = () => undefined
) {
  return render(
    <ReportPanel
      analytics={analytics}
      onAnnounce={onAnnounce}
      organisationId={ORGANISATION}
      pollMs={0}
      session={session()}
    />
  );
}

/** A status read that waits until the test releases it, so a state can be seen. */
function gatedRead(answer: () => Response) {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    handler: async () => {
      await gate;
      return answer();
    },
    release: () => open(),
  };
}

let clickSpy: { mockRestore: () => void } | undefined;

/** Records the links the screen opens (a click on a download link). */
function recordLinks() {
  const opened: Array<{ download: string; href: string }> = [];
  clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      opened.push({ download: this.download, href: this.href });
    });
  return opened;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(downloadScanList).mockClear();
});

afterEach(() => {
  cleanup();
  clickSpy?.mockRestore();
  clickSpy = undefined;
  vi.unstubAllGlobals();
});

describe("saving the scan list for a large event", () => {
  it("builds it on the server, then opens the link as a download", async () => {
    const spy = routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: () => json(200, view("ready")),
    });
    const opened = recordLinks();
    const announce = vi.fn();
    open(LARGE, announce);

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]?.href).toBe(LINK);
    expect(opened[0]?.download).toBe(
      scanListFileName(ANALYTICS.event.event_date)
    );
    expect(announce).toHaveBeenCalledWith(
      "The scan list is ready and downloading to this device."
    );
    expect(countCalls(spy, STREAM)).toBe(0);
    expect(vi.mocked(downloadScanList)).not.toHaveBeenCalled();
  });

  it("shows progress while the server works, and keeps the button off", async () => {
    const read = gatedRead(() => json(200, view("ready")));
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: read.handler,
    });
    recordLinks();
    open();

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    expect(await screen.findByText(WAITING)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Preparing the scan list…" })
    ).toBeDisabled();
    read.release();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: SAVE })).toBeEnabled()
    );
  });

  it("says when the export failed, with the reason", async () => {
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: () => json(200, view("failed", "interrupted")),
    });
    open();

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server stopped building the scan list before it finished."
    );
    expect(screen.getByRole("button", { name: SAVE })).toBeEnabled();
  });

  it("says when the file expired before it was saved", async () => {
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: () => json(200, view("expired")),
    });
    open();

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The scan list expired before it was saved."
    );
  });

  it("states the cap when the event has more scans than one export holds", async () => {
    routeFetch({
      [START]: () => json(413, { detail: "Too many scans" }),
    });
    open();

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "more scans than one download can hold"
    );
  });

  it("says the large lists are unavailable when the server answers 503", async () => {
    routeFetch({
      [START]: () => json(503, { detail: "Not configured" }),
    });
    open();

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Scan lists for very large events are not available right now."
    );
  });

  it("states the wait when the rate limit answers the start", async () => {
    routeFetch({
      [START]: () =>
        json(429, { detail: "Too many requests" }, { "Retry-After": "40" }),
    });
    open();

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many attempts. Try again in 40 seconds."
    );
  });
});

describe("saving the scan list for a small event", () => {
  it("downloads in one request, as before, and never starts a background export", async () => {
    const CSV =
      "time,gate,printed_number,outcome,entry,offline\r\n# end,0 rows\r\n";
    const spy = routeFetch({
      [STREAM]: () => new Response(CSV, { status: 200 }),
    });
    const created = vi.fn(() => "blob:scan-list");
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    const opened = recordLinks();
    open(ANALYTICS);

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(countCalls(spy, START)).toBe(0);
    expect(opened.map((link) => link.download)).toEqual([
      scanListFileName(ANALYTICS.event.event_date),
    ]);
  });

  it("builds in the background when the one-request download stalls", async () => {
    vi.mocked(downloadScanList).mockResolvedValueOnce({
      ok: false,
      problem: { kind: "download-too-slow" },
    });
    const read = gatedRead(() => json(200, view("ready")));
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: read.handler,
    });
    const opened = recordLinks();
    open(ANALYTICS);

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    expect(
      await screen.findByText(
        "The list was too slow to download here, so the server is building it in the background."
      )
    ).toBeInTheDocument();
    read.release();
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]?.href).toBe(LINK);
  });

  it("keeps the cut-short message and saves nothing when the download is cut", async () => {
    vi.mocked(downloadScanList).mockResolvedValueOnce({
      ok: false,
      problem: { kind: "download-stopped" },
    });
    const opened = recordLinks();
    open(ANALYTICS);

    fireEvent.click(await screen.findByRole("button", { name: SAVE }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The download stopped early"
    );
    expect(opened).toHaveLength(0);
  });
});
