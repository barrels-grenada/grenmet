// @vitest-environment jsdom
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganiserApp } from "@/organiser/organiser-app";
import { FRESH_SIGN_IN_KEY, SESSION_STORAGE_KEY } from "@/organiser/session";
import { ANALYTICS, SCANS, SUMMARY } from "@/test/fixtures";
import type { Routes } from "@/test/organiser-fetch";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/organiser-fetch";

// Text matchers, kept at top level (they read the same on every screen).
const NO_EVENTS = /No events yet/u;
const NO_ROLE = /has no Printix role yet/u;
const ROLE_ORGANISER = /Your role here: Organiser/u;
const ROLE_GATE_LEAD = /Your role here: Gate lead/u;
const REFRESH_NOTE = /Refreshes every 10 seconds/u;
const EVENTS_SHOWN = /No events yet|Your role here/u;
const HARBOUR_BUTTON = /Harbour Events/u;
const NORTHERN_BUTTON = /Northern Markets/u;
const NIGHT_MARKET_BUTTON = /Harbour Night Market/u;
const CLOSED_LINE = /Grenada time · Closed/u;

const REDEEM = "POST /api/v1/auth/apps/ticketing/handoff/redeem";
const PENDING_KEY = "barrels:sign-in:pending";
const AUTH = "https://auth.example.test";
const RE_HAS_CODE = /code=/u;
const navigate = vi.fn();
const REFRESH = "POST /api/v1/auth/sessions/refresh";
const LOGOUT = "POST /api/v1/auth/sessions/logout";
const ORGS = "GET /api/v1/ticketing/me/organisations";
const EVENTS = "GET /api/v1/ticketing/org/events";
const EVENT_ID = SUMMARY.event.id;
const SUMMARY_ROUTE = `GET /api/v1/ticketing/org/events/${EVENT_ID}/summary`;
const ANALYTICS_ROUTE = `GET /api/v1/ticketing/org/events/${EVENT_ID}/analytics`;
const SCANS_ROUTE = `GET /api/v1/ticketing/org/events/${EVENT_ID}/scans`;

const EMAIL = "organiser@example.test";
const SESSION_TOKEN = "u".repeat(43);

const HARBOUR = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Events",
  can_manage_events: true,
  can_manage_gates: true,
};
const NORTHERN = {
  id: "8d6f4b2a-9e7c-4d5b-8a3f-1c2e4d6b8a0f",
  name: "Northern Markets",
  can_manage_events: false,
  can_manage_gates: true,
};

const ONE_EVENT_PAGE = {
  items: [SUMMARY.event],
  total: 1,
  page: 1,
  size: 50,
};
const EMPTY_PAGE = { items: [], total: 0, page: 1, size: 50 };

/** The routes of a successful sign-in. Tests override what differs. */
function signInRoutes(overrides: Routes = {}): Routes {
  return {
    [REDEEM]: () =>
      json(
        200,
        loginBody({
          sessionToken: SESSION_TOKEN,
          accessToken: "access-ui",
          email: EMAIL,
        })
      ),
    [ORGS]: () => json(200, [HARBOUR, NORTHERN]),
    [EVENTS]: () => json(200, ONE_EVENT_PAGE),
    [SUMMARY_ROUTE]: () => json(200, SUMMARY),
    [ANALYTICS_ROUTE]: () => json(200, ANALYTICS),
    [SCANS_ROUTE]: () => json(200, SCANS),
    [REFRESH]: () =>
      json(
        200,
        loginBody({
          sessionToken: "v".repeat(43),
          accessToken: "access-ui",
          email: EMAIL,
        })
      ),
    [LOGOUT]: () => json(200, { message: "signed out" }),
    ...overrides,
  };
}

function storedKeys(storage: Storage): string[] {
  return Array.from(
    { length: storage.length },
    (_, index) => storage.key(index) ?? ""
  );
}

/** A sign-in attempt waiting for its return, as startSignIn leaves it. */
function pendingAttempt(
  state = "state-value-0123456789",
  verifier = "v".repeat(43)
) {
  window.sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({ state, verifier })
  );
  return { state, verifier };
}

function comeBackWith(query: string) {
  window.history.replaceState(null, "", `/organiser${query}`);
}

/**
 * Signs in as a person does: presses Sign in with Barrels, then comes back from
 * auth.barrels.gd with the code that goes with this tab's own attempt.
 */
async function signIn() {
  fireEvent.click(screen.getByRole("button", { name: "Sign in with Barrels" }));
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  const { state } = JSON.parse(
    window.sessionStorage.getItem(PENDING_KEY) ?? "{}"
  );
  cleanup();
  comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
  render(
    <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
  );
}

beforeEach(() => {
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true })
  );
  navigate.mockClear();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/organiser");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("sign-in at auth.barrels.gd", () => {
  it("shows one button and no form, and calls nothing when no one is signed in", () => {
    const spy = routeFetch(signInRoutes());
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );

    expect(
      screen.getByRole("heading", { name: "Printix organiser" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Email address")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("sends the browser to auth with a challenge and the exact return address, and nothing secret in the link", async () => {
    // A tracking query on the page must not leak into the registered return address.
    window.history.replaceState(null, "", "/organiser?utm_source=flyer");
    const spy = routeFetch(signInRoutes());
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with Barrels" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));

    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe(AUTH);
    expect(url.pathname).toBe("/continue");
    expect(url.searchParams.get("app")).toBe("ticketing");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toHaveLength(43);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${window.location.origin}/organiser`
    );
    expect(url.searchParams.has("prompt")).toBe(false);
    const stored = JSON.parse(
      window.sessionStorage.getItem(PENDING_KEY) ?? "{}"
    );
    expect(url.searchParams.get("state")).toBe(stored.state);
    expect(url.toString()).not.toContain(stored.verifier);
    expect(spy).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
  });

  it("redeems the code with the verifier, cleans the address first, then offers the organisations", async () => {
    const { state, verifier } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    let addressWhenRedeeming = "unset";
    let redeemBody: Record<string, unknown> = {};
    const spy = routeFetch(
      signInRoutes({
        [REDEEM]: async (request) => {
          addressWhenRedeeming = window.location.search;
          redeemBody = (await request.json()) as Record<string, unknown>;
          return json(
            200,
            loginBody({
              sessionToken: SESSION_TOKEN,
              accessToken: "access-ui",
              email: EMAIL,
            })
          );
        },
      })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );

    await screen.findByRole("heading", { name: "Choose an organisation" });
    expect(addressWhenRedeeming).toBe("");
    expect(window.location.href).not.toMatch(RE_HAS_CODE);
    expect(redeemBody).toEqual({
      code: "one-use-code-0123456789",
      code_verifier: verifier,
      redirect_uri: `${window.location.origin}/organiser`,
      state,
    });
    expect(countCalls(spy, REDEEM)).toBe(1);
    // The privileged rules hold: tab-only sessionStorage, nothing in localStorage.
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBe(
      SESSION_TOKEN
    );
    expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it("keeps everything in memory or sessionStorage: nothing is written to localStorage", async () => {
    routeFetch(signInRoutes());
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    await screen.findByRole("heading", { name: "Choose an organisation" });

    expect(window.localStorage.length).toBe(0);
    expect(storedKeys(window.sessionStorage)).toEqual([SESSION_STORAGE_KEY]);
  });

  // Someone sends a signed-in organiser a /continue link with their own challenge
  // and this app's registered return address, so the browser lands here carrying a
  // code nobody on this laptop asked for.
  describe("a crafted sign-in link", () => {
    it("cannot sign in a tab that never started a sign-in: no request, no session, address cleaned", async () => {
      comeBackWith("?code=attacker-code-0123456789&state=attackers-state-0123");
      const spy = routeFetch(signInRoutes());
      render(
        <OrganiserApp
          apiOrigin={ORIGIN}
          authOrigin={AUTH}
          navigate={navigate}
        />
      );

      expect(
        await screen.findByRole("button", { name: "Sign in with Barrels" })
      ).toBeInTheDocument();
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
      expect(window.sessionStorage.length).toBe(0);
    });

    it("cannot finish a different sign-in this tab started (state mismatch): no request, attempt dropped", async () => {
      pendingAttempt();
      comeBackWith("?code=attacker-code-0123456789&state=attackers-state-0123");
      const spy = routeFetch(signInRoutes());
      render(
        <OrganiserApp
          apiOrigin={ORIGIN}
          authOrigin={AUTH}
          navigate={navigate}
        />
      );

      expect(await screen.findByRole("status")).toHaveTextContent(
        "That sign-in did not finish"
      );
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
      expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
    });

    it("cannot replace the session of an organiser who is already signed in", async () => {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, "u".repeat(43));
      const attempt = pendingAttempt();
      comeBackWith(`?code=attacker-code-0123456789&state=${attempt.state}`);
      const spy = routeFetch(signInRoutes());
      render(
        <OrganiserApp
          apiOrigin={ORIGIN}
          authOrigin={AUTH}
          navigate={navigate}
        />
      );

      await screen.findByRole("heading", { name: "Choose an organisation" });
      expect(countCalls(spy, REDEEM)).toBe(0);
      expect(window.location.search).toBe("");
      expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
    });

    it("also cleans an error return, with no request", async () => {
      pendingAttempt();
      comeBackWith("?error=access_denied&state=state-value-0123456789");
      const spy = routeFetch(signInRoutes());
      render(
        <OrganiserApp
          apiOrigin={ORIGIN}
          authOrigin={AUTH}
          navigate={navigate}
        />
      );
      await screen.findByRole("button", { name: "Sign in with Barrels" });
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
    });
  });

  it("goes back to sign-in with a plain sentence when the code was refused", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    routeFetch(
      signInRoutes({ [REDEEM]: () => json(400, { detail: "expired" }) })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "did not finish or has expired"
    );
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("says the account has no access when the redeem is refused with 403 (no authenticator checked, or no role)", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    routeFetch(
      signInRoutes({ [REDEEM]: () => json(403, { detail: "No access" }) })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You do not have access"
    );
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("asks auth for a fresh credential (prompt=login) after Sign out, until the next sign-in lands", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    routeFetch(signInRoutes({ [ORGS]: () => json(200, [HARBOUR]) }));
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    await screen.findByText(EVENTS_SHOWN);
    navigate.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in with Barrels" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("prompt")).toBe("login");
    expect(window.localStorage.getItem(FRESH_SIGN_IN_KEY)).toBe("1");

    // The return signs in and clears the flag.
    const { state } = JSON.parse(
      window.sessionStorage.getItem(PENDING_KEY) ?? "{}"
    );
    cleanup();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await screen.findByText(EVENTS_SHOWN);
    expect(window.localStorage.getItem(FRESH_SIGN_IN_KEY)).toBeNull();
  });

  it("asks for a fresh credential in a new tab after another tab signed out", async () => {
    // Another tab signed out: only the not-secret flag is shared, through localStorage.
    window.localStorage.setItem(FRESH_SIGN_IN_KEY, "1");
    routeFetch(signInRoutes());
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with Barrels" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("prompt")).toBe("login");
  });

  it("is not connected when the build has no API address, and calls nothing", () => {
    const spy = routeFetch({});
    render(<OrganiserApp apiOrigin="" authOrigin={AUTH} navigate={navigate} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "not connected to their server"
    );
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("choosing an organisation", () => {
  it("opens straight on to the events when there is only one organisation", async () => {
    routeFetch(
      signInRoutes({
        [ORGS]: () => json(200, [HARBOUR]),
        [EVENTS]: () => json(200, EMPTY_PAGE),
      })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();

    expect(await screen.findByText(NO_EVENTS)).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Choose an organisation" })
    ).toBeNull();
    expect(screen.getByText("Harbour Events")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch organisation" })
    ).toBeNull();
    expect(
      window.sessionStorage.getItem("printix-organiser.organisation")
    ).toBe(HARBOUR.id);
  });

  it("says there is no Printix role when the person has no organisation", async () => {
    routeFetch(signInRoutes({ [ORGS]: () => json(200, []) }));
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();

    expect(await screen.findByText(NO_ROLE)).toBeInTheDocument();
  });

  it("shows a picker with several organisations, and remembers the choice for this tab", async () => {
    const spy = routeFetch(signInRoutes());
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();

    const picker = await screen.findByRole("region", {
      name: "Choose an organisation",
    });
    expect(within(picker).getByText("Organiser")).toBeInTheDocument();
    expect(within(picker).getByText("Gate lead")).toBeInTheDocument();
    expect(countCalls(spy, EVENTS)).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: HARBOUR_BUTTON }));
    await screen.findByText(ROLE_ORGANISER);
    expect(
      window.sessionStorage.getItem("printix-organiser.organisation")
    ).toBe(HARBOUR.id);
  });

  it("sends the organisation header with each event call, and the bearer token", async () => {
    const spy = routeFetch(signInRoutes());
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    fireEvent.click(
      await screen.findByRole("button", { name: NORTHERN_BUTTON })
    );

    await screen.findByText(ROLE_GATE_LEAD);
    const eventsCall = spy.mock.calls.find(([request]) =>
      request.url.includes("/ticketing/org/events?")
    )?.[0];
    expect(eventsCall?.headers.get("X-Barrels-Organisation")).toBe(NORTHERN.id);
    expect(eventsCall?.headers.get("Authorization")).toBe("Bearer access-ui");
  });
});

describe("events and counts", () => {
  it("lists events with their date and open or closed state, and opens one", async () => {
    routeFetch(signInRoutes({ [ORGS]: () => json(200, [HARBOUR]) }));
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();

    const row = await screen.findByRole("button", {
      name: NIGHT_MARKET_BUTTON,
    });
    expect(row).toHaveTextContent("26 Dec 2026");
    expect(row).toHaveTextContent("Open");
    fireEvent.click(row);

    expect(await screen.findByText("of 400 issued")).toBeInTheDocument();
    expect(screen.getByText("Not yet in: 278")).toBeInTheDocument();
    expect(screen.getByText("Void")).toBeInTheDocument();
    expect(screen.getByText("Refused: already in")).toBeInTheDocument();
    expect(screen.getByText("Offline conflicts")).toBeInTheDocument();
    expect(screen.getByText(REFRESH_NOTE)).toBeInTheDocument();
  });

  it("reads the summary with the organisation header", async () => {
    const spy = routeFetch(
      signInRoutes({ [ORGS]: () => json(200, [HARBOUR]) })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    fireEvent.click(
      await screen.findByRole("button", { name: NIGHT_MARKET_BUTTON })
    );
    await screen.findByText("of 400 issued");

    const summaryCall = spy.mock.calls.find(([request]) =>
      request.url.endsWith(`/events/${EVENT_ID}/summary`)
    )?.[0];
    expect(summaryCall?.headers.get("X-Barrels-Organisation")).toBe(HARBOUR.id);
  });

  it("refreshes the counts every 10 seconds while the page is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spy = routeFetch(
      signInRoutes({ [ORGS]: () => json(200, [HARBOUR]) })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    fireEvent.click(
      await screen.findByRole("button", { name: NIGHT_MARKET_BUTTON })
    );
    await screen.findByText("of 400 issued");
    expect(countCalls(spy, SUMMARY_ROUTE)).toBe(1);

    await vi.advanceTimersByTimeAsync(10_000);
    await waitFor(() => expect(countCalls(spy, SUMMARY_ROUTE)).toBe(2));
  });

  it("keeps the last counts on screen and says why when a later read fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    routeFetch(
      signInRoutes({
        [ORGS]: () => json(200, [HARBOUR]),
        [SUMMARY_ROUTE]: () => {
          reads += 1;
          return reads === 1
            ? json(200, SUMMARY)
            : json(503, { detail: "down" });
        },
      })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    fireEvent.click(
      await screen.findByRole("button", { name: NIGHT_MARKET_BUTTON })
    );
    await screen.findByText("of 400 issued");

    // The second read is the 10-second refresh.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The Printix service is not available right now."
    );
    expect(screen.getByText("of 400 issued")).toBeInTheDocument();
  });
});

describe("a reload and the session", () => {
  it("renews a stored session on reload and goes straight to the organisations", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, SESSION_TOKEN);
    routeFetch(signInRoutes());
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );

    expect(
      await screen.findByRole("heading", { name: "Choose an organisation" })
    ).toBeInTheDocument();
    expect(screen.getByText(`Signed in as ${EMAIL}`)).toBeInTheDocument();
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBe(
      "v".repeat(43)
    );
  });

  it("returns to sign-in with a plain notice when the server ends the stored session", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, SESSION_TOKEN);
    routeFetch(
      signInRoutes({
        [REFRESH]: () => json(401, { detail: "Invalid or expired session" }),
      })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );

    expect(
      await screen.findByText("Your session has ended. Sign in again.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Printix organiser" })
    ).toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("signs out: the server is told, and this tab forgets the person", async () => {
    const spy = routeFetch(
      signInRoutes({ [ORGS]: () => json(200, [HARBOUR]) })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    await screen.findByText(EVENTS_SHOWN);
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true })
    );
    const back = vi.fn();
    function OpenStep() {
      useBackStep(true, back);
      return null;
    }
    render(<OpenStep />);
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    navigate.mockImplementationOnce(() => {
      window.history.replaceState(null, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(
      await screen.findByRole("button", { name: "Sign in with Barrels" })
    ).toBeInTheDocument();
    expect(countCalls(spy, LOGOUT)).toBe(1);
    // Online, Sign out goes on to auth.barrels.gd, which can end the Barrels
    // account session in this browser too.
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
    expect(back).not.toHaveBeenCalled();
    const url = new URL(navigate.mock.calls.at(-1)?.[0] as string);
    expect(url.origin).toBe(AUTH);
    expect(url.pathname).toBe("/signed-out");
    expect(url.searchParams.get("app")).toBe("ticketing");
    // Only the not-secret flag stays, in localStorage so a new tab sees it too: the
    // next sign-in, in any tab, asks for a fresh credential.
    expect(window.sessionStorage.length).toBe(0);
    expect(storedKeys(window.localStorage)).toEqual([FRESH_SIGN_IN_KEY]);
  });
});

describe("review fixes: refresh loss, second 401, pages, status and pauses", () => {
  it("a lost refresh answer leads to the dropped-connection message on the next try", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, SESSION_TOKEN);
    let refreshes = 0;
    routeFetch(
      signInRoutes({
        [ORGS]: () => json(200, [HARBOUR, NORTHERN]),
        [REFRESH]: () => {
          refreshes += 1;
          if (refreshes === 1) {
            return Promise.reject(
              Object.assign(new Error("timed out"), { name: "TimeoutError" })
            );
          }
          return json(401, { detail: "Invalid or expired session" });
        },
      })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );

    // The first answer never arrived: the screen offers a retry.
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    expect(
      await screen.findByText(
        "You were signed out because the connection dropped. Sign in again."
      )
    ).toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("a second 401 after a refresh returns to sign-in, not to a Try again screen", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, SESSION_TOKEN);
    routeFetch(
      signInRoutes({
        [ORGS]: () => json(401, { detail: "Could not validate credentials" }),
      })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );

    expect(
      await screen.findByText("Your session has ended. Sign in again.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Printix organiser" })
    ).toBeInTheDocument();
  });

  it("an empty page past the end goes back to the last page", async () => {
    routeFetch(
      signInRoutes({
        [ORGS]: () => json(200, [HARBOUR]),
        [EVENTS]: (request) =>
          new URL(request.url).searchParams.get("page") === "2"
            ? json(200, { items: [], total: 50, page: 2, size: 50 })
            : json(200, {
                items: [SUMMARY.event],
                total: 51,
                page: 1,
                size: 50,
              }),
      })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    await screen.findByRole("button", { name: NIGHT_MARKET_BUTTON });

    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(
      await screen.findByRole("button", { name: NIGHT_MARKET_BUTTON })
    ).toBeInTheDocument();
    expect(screen.getByText("Showing 1 to 50 of 51")).toBeInTheDocument();
  });

  it("takes the event's status from the polled summary, so a closing event updates", async () => {
    routeFetch(
      signInRoutes({
        [ORGS]: () => json(200, [HARBOUR]),
        [SUMMARY_ROUTE]: () =>
          json(200, {
            ...SUMMARY,
            event: { ...SUMMARY.event, status: "closed" },
          }),
      })
    );
    render(
      <OrganiserApp apiOrigin={ORIGIN} authOrigin={AUTH} navigate={navigate} />
    );
    await signIn();
    fireEvent.click(
      await screen.findByRole("button", { name: NIGHT_MARKET_BUTTON })
    );

    expect(await screen.findByText(CLOSED_LINE)).toBeInTheDocument();
  });

  it("does not read again during a rate-limit pause, even when the tab is flipped", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    const spy = routeFetch(
      signInRoutes({
        [ORGS]: () => json(200, [HARBOUR]),
        [SUMMARY_ROUTE]: () =>
          json(429, { error: "slow down" }, { "Retry-After": "30" }),
      })
    );
    try {
      render(
        <OrganiserApp
          apiOrigin={ORIGIN}
          authOrigin={AUTH}
          navigate={navigate}
        />
      );
      await signIn();
      fireEvent.click(
        await screen.findByRole("button", { name: NIGHT_MARKET_BUTTON })
      );
      expect(
        await screen.findByText("Try again in 30 seconds.", { exact: false })
      ).toBeInTheDocument();
      expect(countCalls(spy, SUMMARY_ROUTE)).toBe(1);

      for (let flip = 0; flip < 5; flip += 1) {
        visibility = "hidden";
        document.dispatchEvent(new Event("visibilitychange"));
        visibility = "visible";
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(countCalls(spy, SUMMARY_ROUTE)).toBe(1);

      await vi.advanceTimersByTimeAsync(30_000);
      await waitFor(() =>
        expect(countCalls(spy, SUMMARY_ROUTE)).toBeGreaterThanOrEqual(2)
      );
    } finally {
      // Remove the override so other tests see the real visibility state.
      Reflect.deleteProperty(document, "visibilityState");
    }
  });
});
