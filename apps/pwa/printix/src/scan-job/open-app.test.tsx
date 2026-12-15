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
import { PENDING_GRANT_KEY } from "@/scan-job/grant";
import { OpenApp } from "@/scan-job/open-app";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  type Routes,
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

const GONE_TITLE = /expired or was already used/u;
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

  it("says the account cannot open the job on 403 (other organisation or no role), and offers sign out", async () => {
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

describe("a Scan grant link, signed out", () => {
  it("asks to sign in, calls nothing, and holds the token only for this tab", () => {
    const spy = routeFetch(signedInRoutes());
    renderOpen();

    expect(screen.getByRole("button", { name: SIGN_IN })).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("");
    expect(window.sessionStorage.getItem(PENDING_GRANT_KEY)).toBe(GRANT_TOKEN);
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
    window.sessionStorage.setItem(PENDING_GRANT_KEY, GRANT_TOKEN);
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
