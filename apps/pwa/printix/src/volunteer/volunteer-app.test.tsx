// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countCalls, json, ORIGIN, routeFetch } from "@/test/organiser-fetch";
import { DEVICE_KEY, INVITE_KEY, inviteFromFragment } from "@/volunteer/invite";
import { VolunteerApp } from "@/volunteer/volunteer-app";

const OPEN = "POST /api/v1/events/scan-volunteer/open";
const OTHER_PHONE = /open on another phone/u;
const ENDED = /This link has ended/u;
const NEEDS_LINK = /needs a volunteer link/u;
const NOT_CONNECTED = /not connected/u;
const SECRET = "invite-secret-for-tests-0123456789";

const SESSION = {
  job_id: "3f1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  listing_id: "5a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  event_title: "Harbour Night Market",
  access_until: "2026-12-20T05:00:00Z",
  verification_key: "k".repeat(43),
  token_format: { prefix: "bi1", purpose: "invite", tag_bytes: 16 },
};

function visit(hash: string) {
  window.history.replaceState(null, "", `/volunteer${hash}`);
}

beforeEach(() => {
  window.localStorage.clear();
  visit(`#invite=${SECRET}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function answer(status: number, body: unknown = { detail: "x" }) {
  return routeFetch({ [OPEN]: () => json(status, body) });
}

describe("VolunteerApp", () => {
  it("opens the link, sends both headers and scrubs the address", async () => {
    const spy = answer(200, SESSION);
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    expect(await screen.findByText("Harbour Night Market")).toBeInTheDocument();
    expect(window.location.hash).toBe("");
    const request = spy.mock.calls.at(0)?.at(0) as Request;
    expect(request.headers.get("X-Scan-Invite")).toBe(SECRET);
    const device = request.headers.get("X-Scan-Device");
    expect(device).toBe(window.localStorage.getItem(DEVICE_KEY));
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("keeps the same device id on the next visit and reuses the saved link", async () => {
    const spy = answer(200, SESSION);
    const { unmount } = render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("Harbour Night Market");
    unmount();
    visit("");
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await waitFor(() => expect(countCalls(spy, OPEN)).toBe(2));
    const opens = spy.mock.calls
      .map(([call]) => call as Request)
      .filter((call) => new URL(call.url).pathname.endsWith("/open"));
    const first = opens.at(0) as Request;
    const second = opens.at(1) as Request;
    expect(second.headers.get("X-Scan-Device")).toBe(
      first.headers.get("X-Scan-Device")
    );
    expect(second.headers.get("X-Scan-Invite")).toBe(SECRET);
  });

  it("says another phone has the link (403) and keeps the link", async () => {
    answer(403);
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    expect(await screen.findByText(OTHER_PHONE)).toBeInTheDocument();
    expect(window.localStorage.getItem(INVITE_KEY)).toBe(SECRET);
  });

  it("says the link has ended (410) and forgets it", async () => {
    answer(410);
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    expect(await screen.findByText(ENDED)).toBeInTheDocument();
    expect(window.localStorage.getItem(INVITE_KEY)).toBeNull();
  });

  it("says there is no signal and retries", async () => {
    let calls = 0;
    const spy = routeFetch({
      [OPEN]: () => {
        calls += 1;
        if (calls === 1) {
          throw new TypeError("Failed to fetch");
        }
        return json(200, SESSION);
      },
    });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    expect(await screen.findByText("No signal")).toBeInTheDocument();
    expect(window.localStorage.getItem(INVITE_KEY)).toBe(SECRET);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Harbour Night Market")).toBeInTheDocument();
    expect(countCalls(spy, OPEN)).toBe(2);
  });

  it("asks for a link when there is none", async () => {
    visit("");
    const spy = answer(200, SESSION);
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    expect(await screen.findByText(NEEDS_LINK)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("forgets the saved link but keeps the device id", async () => {
    answer(403);
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText(OTHER_PHONE);
    const device = window.localStorage.getItem(DEVICE_KEY);
    fireEvent.click(screen.getByRole("button", { name: "Forget this link" }));
    expect(window.localStorage.getItem(INVITE_KEY)).toBeNull();
    expect(window.localStorage.getItem(DEVICE_KEY)).toBe(device);
    expect(screen.getByText(NEEDS_LINK)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Forget this link" })
    ).toBeNull();
  });

  it("offers no Forget button while the link is opening", async () => {
    routeFetch({ [OPEN]: () => new Promise<Response>(() => undefined) });
    render(<VolunteerApp apiOrigin={ORIGIN} />);
    await screen.findByText("Opening your link…");
    expect(
      screen.queryByRole("button", { name: "Forget this link" })
    ).toBeNull();
  });

  it("says so when the build is not connected", () => {
    render(<VolunteerApp apiOrigin="" />);
    expect(screen.getByRole("alert")).toHaveTextContent(NOT_CONNECTED);
  });
});

describe("inviteFromFragment", () => {
  it("reads the secret and ignores other fragments", () => {
    expect(inviteFromFragment(`#invite=${SECRET}`)).toBe(SECRET);
    expect(inviteFromFragment("#grant=abc")).toBeNull();
    expect(inviteFromFragment("")).toBeNull();
  });
});
