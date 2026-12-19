// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganiserApp } from "@/organiser/organiser-app";
import { SESSION_STORAGE_KEY } from "@/organiser/session";
import {
  HELD_GRANT_MINUTES,
  heldGrant,
  holdGrant,
  PENDING_GRANT_KEY,
} from "@/scan-job/grant";
import { OpenApp } from "@/scan-job/open-app";
import type { Routes } from "@/test/organiser-fetch";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/organiser-fetch";

const AUTH = "https://auth.example.test";
const REDEEM_GRANT = "POST /api/v1/events/me/scan-grants/redeem";
const REFRESH = "POST /api/v1/auth/sessions/refresh";
const SIGN_IN_REDEEM = "POST /api/v1/auth/apps/ticketing/handoff/redeem";
const ORGS = "GET /api/v1/ticketing/me/organisations";
const PENDING_KEY = "barrels:sign-in:pending";
const SESSION_TOKEN = "u".repeat(43);
const GRANT_TOKEN = "grant-token-for-tests-0123456789";
const navigate = vi.fn();

const JOB = {
  job_id: "3f1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  listing_id: "5a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  organisation_id: "org-harbour-01",
  state: "open",
  event_title: "Harbour Night Market",
  verification_key: "k".repeat(43),
  token_format: { prefix: "bj1", purpose: "job", tag_bytes: 16 },
};

const GONE_TITLE = /This link has expired/u;
const USED_TITLE = /This link was already used/u;
const MAYBE_USED_TITLE = /may already have been used/u;
const WRONG_ORG_TITLE = /not in the organisation/u;
const NO_ROLE_TITLE = /no door-scanning role/u;
const UNAVAILABLE_TITLE = /not available for this organisation/u;
const NOT_ALLOWED_TITLE = /cannot open this job/u;
const BAD_LINK_TITLE = /not a Scan link/u;
const NO_LINK = /needs a Scan link/u;
const OPENED = /Scan job open/u;
const SIGN_IN = "Sign in with Barrels";

function signedInRoutes(overrides: Routes = {}): Routes {
  return {
    [REFRESH]: () =>
      json(
        200,
        loginBody({ sessionToken: "v".repeat(43), accessToken: "a-1" })
      ),
    ...overrides,
  };
}

function openAt(hash: string) {
  window.history.replaceState(null, "", `/open${hash}`);
}

function renderOpen() {
  return render(
    <OpenApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
  );
}

function signIn() {
  window.sessionStorage.setItem(SESSION_STORAGE_KEY, SESSION_TOKEN);
}

beforeEach(() => {
  navigate.mockClear();
  window.sessionStorage.clear();
  window.localStorage.clear();
  openAt(`#grant=${GRANT_TOKEN}`);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("a Scan grant link, signed in", () => {
  it("opens the job and removes the token from the address", async () => {
    const spy = routeFetch(
      signedInRoutes({ [REDEEM_GRANT]: () => json(200, JOB) })
    );
    signIn();
    renderOpen();

    expect(await screen.findByText(OPENED)).toBeInTheDocument();
    expect(screen.getByText("Harbour Night Market")).toBeInTheDocument();
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain(GRANT_TOKEN);
    expect(window.sessionStorage.getItem(PENDING_GRANT_KEY)).toBeNull();
    expect(document.body.textContent).not.toContain(JOB.verification_key);
    const call = spy.mock.calls.find(
      ([request]) =>
        new URL(request.url).pathname.endsWith("/redeem") &&
        request.url.includes("scan-grants")
    );
    expect(await call?.[0].clone().json()).toEqual({ token: GRANT_TOKEN });
  });

  it("says a link is expired or used on 410, and does not keep the token", async () => {
    routeFetch(
      signedInRoutes({
        [REDEEM_GRANT]: () =>
          json(410, {
            detail: "This link has expired or was already used.",
            code: "SCAN_GRANT_GONE",
          }),
      })
    );
    signIn();
    renderOpen();

    expect(await screen.findByText(GONE_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_GRANT_KEY)).toBeNull();
  });

  it("says a used link was already used (SCAN_GRANT_USED)", async () => {
    routeFetch(
      signedInRoutes({
        [REDEEM_GRANT]: () =>
          json(410, { detail: "used", code: "SCAN_GRANT_USED" }),
      })
    );
    signIn();
    renderOpen();
    expect(await screen.findByText(USED_TITLE)).toBeInTheDocument();
    expect(window.sessionStorage.getItem(PENDING_GRANT_KEY)).toBeNull();
  });

  it.each([
    ["SCAN_WRONG_ORGANISATION", WRONG_ORG_TITLE],
    ["SCAN_NO_DOOR_ROLE", NO_ROLE_TITLE],
    ["SCAN_ORGANISATION_UNAVAILABLE", UNAVAILABLE_TITLE],
  ])("says the specific reason for a 403 coded %s", async (code, title) => {
    routeFetch(
      signedInRoutes({
        [REDEEM_GRANT]: () => json(403, { detail: "no", code }),
      })
    );
    signIn();
    renderOpen();
    expect(await screen.findByText(title)).toBeInTheDocument();
    // A refusal about the account keeps the link for another account.
    expect(heldGrant(window.sessionStorage)).toBe(GRANT_TOKEN);
  });

  it("says the link may already be used when Try again after a failure answers 410", async () => {
    let calls = 0;
    routeFetch(
      signedInRoutes({
        [REDEEM_GRANT]: () => {
          calls += 1;
          return calls === 1
            ? json(503, { detail: "down" })
            : json(410, { detail: "used", code: "SCAN_GRANT_USED" });
        },
      })
    );
    signIn();
    renderOpen();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(MAYBE_USED_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(USED_TITLE)).toBeNull();
  });

  it("says the account cannot open the job on a 403 with no known code, and offers sign out", async () => {
    routeFetch(
      signedInRoutes({
        [REDEEM_GRANT]: () =>
          json(403, { detail: "Your account can't open this Scan job" }),
        "POST /api/v1/auth/sessions/logout": () => json(200, { message: "ok" }),
      })
    );
    signIn();
    renderOpen();

    expect(await screen.findByText(NOT_ALLOWED_TITLE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(
      await screen.findByRole("button", { name: SIGN_IN })
    ).toBeInTheDocument();
  });

  it("says it is not a Scan link on 422", async () => {
    routeFetch(
      signedInRoutes({ [REDEEM_GRANT]: () => json(422, { detail: "bad" }) })
    );
    signIn();
    renderOpen();
    expect(await screen.findByText(BAD_LINK_TITLE)).toBeInTheDocument();
  });

  it("offers Try again when the server is unavailable, and the retry can open the job", async () => {
    let calls = 0;
    routeFetch(
      signedInRoutes({
        [REDEEM_GRANT]: () => {
          calls += 1;
          return calls === 1 ? json(503, { detail: "down" }) : json(200, JOB);
        },
      })
    );
    signIn();
    renderOpen();

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(OPENED)).toBeInTheDocument();
  });

  it("answers an unexpected shape with a failure, never an opened job", async () => {
    routeFetch(
      signedInRoutes({ [REDEEM_GRANT]: () => json(200, { job_id: "x" }) })
    );
    signIn();
    renderOpen();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(OPENED)).toBeNull();
  });
});

describe("a held Scan link", () => {
  it("is forgotten after the expiry and kept before it", () => {
    const start = 1_000_000;
    holdGrant(window.sessionStorage, GRANT_TOKEN, start);
    const before = start + (HELD_GRANT_MINUTES * 60_000 - 1);
    expect(heldGrant(window.sessionStorage, before)).toBe(GRANT_TOKEN);
    expect(
      heldGrant(window.sessionStorage, start + HELD_GRANT_MINUTES * 60_000)
    ).toBeNull();
    // Expired means dropped, not just ignored.
    expect(window.sessionStorage.getItem(PENDING_GRANT_KEY)).toBeNull();
  });

  it("treats a value this code did not write as nothing held", () => {
    window.sessionStorage.setItem(PENDING_GRANT_KEY, GRANT_TOKEN);
    expect(heldGrant(window.sessionStorage)).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_GRANT_KEY)).toBeNull();
  });

  it("is dropped when the person signs out in /organiser", async () => {
    window.history.replaceState(null, "", "/organiser");
    routeFetch(
      signedInRoutes({
        [ORGS]: () =>
          json(200, [{ id: "org-harbour-01", name: "Harbour", role: "owner" }]),
        "POST /api/v1/auth/sessions/logout": () => json(200, { message: "ok" }),
      })
    );
    signIn();
    holdGrant(window.sessionStorage, GRANT_TOKEN);
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await screen.findByRole("button", { name: SIGN_IN });
    expect(window.sessionStorage.getItem(PENDING_GRANT_KEY)).toBeNull();
  });
});

describe("a Scan grant link, signed out", () => {
  it("asks to sign in, calls nothing, and holds the token only for this tab", () => {
    const spy = routeFetch(signedInRoutes());
    renderOpen();

    expect(screen.getByRole("button", { name: SIGN_IN })).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("");
    expect(heldGrant(window.sessionStorage)).toBe(GRANT_TOKEN);
    expect(window.localStorage.length).toBe(0);
  });

  it("sends the person to auth with the organiser return address", async () => {
    routeFetch(signedInRoutes());
    renderOpen();
    fireEvent.click(screen.getByRole("button", { name: SIGN_IN }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe(AUTH);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${window.location.origin}/organiser`
    );
    expect(url.href).not.toContain(GRANT_TOKEN);
  });

  it("after sign-in the organiser screen sends the person back to the link", async () => {
    const spy = routeFetch(
      signedInRoutes({
        [SIGN_IN_REDEEM]: () =>
          json(
            200,
            loginBody({ sessionToken: SESSION_TOKEN, accessToken: "a-2" })
          ),
        [ORGS]: () => json(200, []),
      })
    );
    holdGrant(window.sessionStorage, GRANT_TOKEN);
    window.sessionStorage.setItem(
      PENDING_KEY,
      JSON.stringify({
        state: "state-value-0123456789",
        verifier: "v".repeat(43),
      })
    );
    window.history.replaceState(
      null,
      "",
      "/organiser?code=one-use-code-0123456789&state=state-value-0123456789"
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/open"));
    expect(countCalls(spy, ORGS)).toBe(0);
  });

  it("without a link says so and calls nothing", () => {
    openAt("");
    const spy = routeFetch(signedInRoutes());
    signIn();
    renderOpen();
    expect(screen.getByText(NO_LINK)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("ends the session cleanly when the server refuses the sign-in", async () => {
    routeFetch({
      [REFRESH]: () => json(401, { detail: "no" }),
      [REDEEM_GRANT]: () => json(401, { detail: "no" }),
    });
    signIn();
    renderOpen();
    expect(
      await screen.findByRole("button", { name: SIGN_IN })
    ).toBeInTheDocument();
  });
});
