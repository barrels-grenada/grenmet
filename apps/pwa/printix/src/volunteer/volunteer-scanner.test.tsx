// @vitest-environment jsdom
import { signScanToken } from "@barrelsgd/pwa-kit/lib/scan-token";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countCalls, json, ORIGIN, routeFetch } from "@/test/organiser-fetch";
import { INVITE_KEY } from "@/volunteer/invite";
import { LIST_KEY } from "@/volunteer/list-store";
import { VolunteerApp } from "@/volunteer/volunteer-app";

// The camera needs a real phone; a button stands in for one read.
vi.mock("@barrelsgd/pwa-kit/components/barcode-camera", () => ({
  BarcodeCamera: ({ onRead }: { onRead: (value: string) => void }) => (
    <button onClick={() => onRead(window.__nextRead ?? "")} type="button">
      Read ticket
    </button>
  ),
}));

declare global {
  interface Window {
    __nextRead?: string;
  }
}

const OPEN = "POST /api/v1/events/scan-volunteer/open";
const LIST = "POST /api/v1/events/scan-volunteer/ticket-list";
const SCANS = "POST /api/v1/events/scan-volunteer/scans";
const SEARCH = "POST /api/v1/events/scan-volunteer/guest-search";
const AT_LEAST_THREE = /at least 3 letters/u;
const SECRET = "invite-secret-for-tests-0123456789";
const KEY = new Uint8Array(32).fill(7);
const FORMAT = { prefix: "BS1", purpose: "events-scan-ticket", tagBytes: 12 };
const JOB = "3f1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

const SESSION = {
  job_id: JOB,
  listing_id: "5a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  event_title: "Harbour Night Market",
  access_until: "2026-12-20T05:00:00Z",
  verification_key: b64url(KEY),
  token_format: {
    prefix: FORMAT.prefix,
    purpose: FORMAT.purpose,
    tag_bytes: FORMAT.tagBytes,
  },
};

async function listWith(code: string, admitted = false) {
  return {
    job_id: JOB,
    listing_id: SESSION.listing_id,
    generated_at: "2026-12-15T12:00:00Z",
    tickets: [
      { code, token: await signScanToken(FORMAT, KEY, code), admitted },
    ],
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", `/volunteer#invite=${SECRET}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.__nextRead = undefined;
});

describe("VolunteerScanner", () => {
  it("scans offline, queues the scan and syncs it with the invite headers", async () => {
    const token = await signScanToken(FORMAT, KEY, "ABCD2345");
    let online = true;
    let sent = false;
    const spy = routeFetch({
      [OPEN]: () => json(200, SESSION),
      [LIST]: async () => {
        if (!online) {
          throw new TypeError("Failed to fetch");
        }
        return json(200, await listWith("ABCD2345", sent));
      },
      [SCANS]: async (request) => {
        if (!online) {
          throw new TypeError("Failed to fetch");
        }
        const body = (await request.json()) as {
          scans: { client_id: string; value: string }[];
        };
        expect(body.scans[0]?.value).toBe(token);
        sent = true;
        return json(200, {
          job_id: JOB,
          results: [
            { client_id: body.scans[0]?.client_id, outcome: "admitted" },
          ],
        });
      },
    });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("Harbour Night Market");
    await waitFor(() => expect(countCalls(spy, LIST)).toBe(1));
    expect(window.localStorage.getItem(LIST_KEY)).toContain("ABCD2345");
    online = false;
    window.__nextRead = token;
    fireEvent.click(screen.getByRole("button", { name: "Read ticket" }));
    expect(await screen.findByText("Let them in")).toBeInTheDocument();
    expect(
      await screen.findByText("1 scan waiting to send.")
    ).toBeInTheDocument();
    online = true;
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("All scans sent.")).toBeInTheDocument();
    const request = spy.mock.calls
      .map(([call]) => call as Request)
      .find((call) => new URL(call.url).pathname.endsWith("/scans"));
    expect(request?.headers.get("X-Scan-Invite")).toBe(SECRET);
    // The same ticket again, a moment later, is already used.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    fireEvent.click(screen.getByRole("button", { name: "Read ticket" }));
    expect(await screen.findByText("Already used")).toBeInTheDocument();
  });

  it("rejects a token from another key", async () => {
    routeFetch({
      [OPEN]: () => json(200, SESSION),
      [LIST]: async () => json(200, await listWith("ABCD2345")),
    });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("Harbour Night Market");
    window.__nextRead = await signScanToken(
      FORMAT,
      new Uint8Array(32).fill(9),
      "ABCD2345"
    );
    fireEvent.click(screen.getByRole("button", { name: "Read ticket" }));
    expect(await screen.findByText("Not a valid ticket")).toBeInTheDocument();
  });

  it("clears the phone when a sync answers 410 (revoked)", async () => {
    const token = await signScanToken(FORMAT, KEY, "ABCD2345");
    let revoked = false;
    routeFetch({
      [OPEN]: () => json(200, SESSION),
      [LIST]: async () =>
        revoked
          ? json(410, { detail: "gone" })
          : json(200, await listWith("ABCD2345")),
      [SCANS]: () => json(410, { detail: "gone" }),
    });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("Harbour Night Market");
    await waitFor(() =>
      expect(window.localStorage.getItem(LIST_KEY)).toContain("ABCD2345")
    );
    window.__nextRead = token;
    fireEvent.click(screen.getByRole("button", { name: "Read ticket" }));
    await screen.findByText("Let them in");
    revoked = true;
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("This link has ended")).toBeInTheDocument();
    expect(window.localStorage.getItem(LIST_KEY)).toBeNull();
    expect(window.localStorage.getItem(INVITE_KEY)).toBeNull();
    expect(window.localStorage.getItem(`pwa-kit.scans.${JOB}`)).toBeNull();
  });

  it("finds a guest by name and lets them in through the same engine", async () => {
    const token = await signScanToken(FORMAT, KEY, "ABCD2345");
    const spy = routeFetch({
      [OPEN]: () => json(200, SESSION),
      [LIST]: () =>
        json(200, {
          ...SESSION,
          tickets: [],
          generated_at: "2026-12-15T12:00:00Z",
        }),
      [SCANS]: () => json(200, { job_id: JOB, results: [] }),
      [SEARCH]: async (request) => {
        expect(((await request.json()) as { query: string }).query).toBe("ann");
        return json(200, {
          results: [
            { name: "Ann B.", code: "ABCD2345", token, admitted: false },
          ],
          truncated: false,
        });
      },
    });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("Harbour Night Market");
    fireEvent.change(screen.getByLabelText("Guest name"), {
      target: { value: "ann" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Ann B.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Let in" }));
    expect(await screen.findByText("Let them in")).toBeInTheDocument();
    expect(countCalls(spy, SEARCH)).toBe(1);
  });

  it("asks for three letters before searching", async () => {
    const spy = routeFetch({ [OPEN]: () => json(200, SESSION) });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("Harbour Night Market");
    fireEvent.change(screen.getByLabelText("Guest name"), {
      target: { value: "an" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText(AT_LEAST_THREE)).toBeInTheDocument();
    expect(countCalls(spy, SEARCH)).toBe(0);
  });

  it("wipes link, list and queue when /open answers 410", async () => {
    window.localStorage.setItem(
      LIST_KEY,
      JSON.stringify({ jobId: JOB, entries: {} })
    );
    window.localStorage.setItem(`pwa-kit.scans.${JOB}`, "[]");
    routeFetch({ [OPEN]: () => json(410, { detail: "gone" }) });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("This link has ended");
    expect(window.localStorage.getItem(LIST_KEY)).toBeNull();
    expect(window.localStorage.getItem(`pwa-kit.scans.${JOB}`)).toBeNull();
    expect(window.localStorage.getItem(INVITE_KEY)).toBeNull();
  });

  it("wipes link, list and queue on Forget this link", async () => {
    routeFetch({
      [OPEN]: () => json(200, SESSION),
      [LIST]: async () => json(200, await listWith("ABCD2345")),
    });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("Harbour Night Market");
    await waitFor(() =>
      expect(window.localStorage.getItem(LIST_KEY)).toContain("ABCD2345")
    );
    window.localStorage.setItem(`pwa-kit.scans.${JOB}`, "[]");
    fireEvent.click(screen.getByRole("button", { name: "Forget this link" }));
    expect(window.localStorage.getItem(LIST_KEY)).toBeNull();
    expect(window.localStorage.getItem(`pwa-kit.scans.${JOB}`)).toBeNull();
    expect(window.localStorage.getItem(INVITE_KEY)).toBeNull();
  });

  it("uploads every batch of queued scans before a 410 on the list clears the phone", async () => {
    const total = 501;
    const token = await signScanToken(FORMAT, KEY, "ABCD2345");
    window.localStorage.setItem(
      LIST_KEY,
      JSON.stringify({
        jobId: JOB,
        entries: { ABCD2345: { admitted: false, token } },
      })
    );
    window.localStorage.setItem(
      `pwa-kit.scans.${JOB}`,
      JSON.stringify(
        Array.from({ length: total }, (_, n) => ({
          code: "ABCD2345",
          ref: `ref-${n}`,
          scannedAt: "2026-12-15T12:00:00.000Z",
        }))
      )
    );
    let uploaded = 0;
    routeFetch({
      [OPEN]: () => json(200, SESSION),
      [SCANS]: async (request) => {
        const body = (await request.json()) as {
          scans: { client_id: string }[];
        };
        uploaded += body.scans.length;
        return json(200, {
          job_id: JOB,
          results: body.scans.map((scan) => ({
            client_id: scan.client_id,
            outcome: "duplicate",
          })),
        });
      },
      [LIST]: () => json(410, { detail: "ended" }),
    });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("This link has ended");
    expect(uploaded).toBe(total);
    expect(window.localStorage.getItem(`pwa-kit.scans.${JOB}`)).toBeNull();
  });
});
