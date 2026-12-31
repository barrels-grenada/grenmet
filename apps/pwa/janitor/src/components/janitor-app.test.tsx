// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JanitorApp } from "@/components/janitor-app";
import { keepLabelFromPath, takePendingLabel } from "@/lib/pending-label";
import { FRESH_SIGN_IN_KEY, SESSION_STORAGE_KEY } from "@/lib/session";
import { countCalls, json, loginBody, routeFetch } from "@/test/janitor-fetch";

const env = vi.hoisted(() => ({
  SITE_URL: "https://janitor.barrels.gd",
  AUTH_URL: "https://auth.example.test",
  API_URL: "https://api.example.test" as string | null,
}));
vi.mock("@/env", () => ({ env }));

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const LOGOUT = "POST /api/v1/auth/sessions/logout";
const REDEEM = "POST /api/v1/auth/apps/janitor/handoff/redeem";
const PENDING_KEY = "barrels:sign-in:pending";
const RE_HAS_CODE = /code=/u;

// Cleaners never read an issue number; those stay in code comments.
const RE_ISSUE_NUMBER = /#\d/u;
const RE_ASK_YOUR_SUPERVISOR = /Ask to join, and your supervisor/u;
const RE_NOT_CONNECTED = /not connected to its service/u;
const RE_SECOND_SIGNED_IN = /Second Cleaner signed in on this phone/u;
const RE_WAITING_OF_FIRST = /1 waiting to send for Test Cleaner/u;
const RE_TWO_OF_FIRST = /2 waiting to send for Test Cleaner/u;
const RE_WAITING_OF_SECOND = /Signing Second Cleaner out deletes it/u;
const RE_SESSION_ENDED = /session has ended/u;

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
  window.history.replaceState(null, "", `/${query}`);
}

beforeEach(() => {
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true })
  );
  env.API_URL = "https://api.example.test";
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("Janitor sign-in at auth.barrels.gd", () => {
  it("shows one button and no form, and calls nothing when no one is signed in", async () => {
    const spy = routeFetch({});
    render(<JanitorApp />);

    expect(
      await screen.findByRole("heading", { name: "Sign in to Janitor" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("sends the browser to auth with a challenge and the exact return address, and nothing secret in the link", async () => {
    // A tracking query on the page must not leak into the registered return address.
    window.history.replaceState(null, "", "/?utm_source=flyer");
    const spy = routeFetch({});
    const navigate = vi.fn();
    render(<JanitorApp navigate={navigate} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in with Barrels" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));

    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.pathname).toBe("/continue");
    expect(url.searchParams.get("app")).toBe("janitor");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toHaveLength(43);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${window.location.origin}/`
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

  it("redeems the code with the verifier, cleans the address first, then opens Today", async () => {
    const { state, verifier } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    let addressWhenRedeeming = "unset";
    let redeemBody: Record<string, unknown> = {};
    const spy = routeFetch({
      [REDEEM]: async (request) => {
        addressWhenRedeeming = window.location.search;
        redeemBody = (await request.json()) as Record<string, unknown>;
        return json(200, loginBody({ sessionToken: "s-9" }));
      },
    });
    render(<JanitorApp />);

    expect(
      await screen.findByRole("heading", { name: "Today" })
    ).toBeInTheDocument();
    expect(addressWhenRedeeming).toBe("");
    expect(window.location.href).not.toMatch(RE_HAS_CODE);
    expect(redeemBody).toEqual({
      code: "one-use-code-0123456789",
      code_verifier: verifier,
      redirect_uri: `${window.location.origin}/`,
      state,
    });
    expect(countCalls(spy, REDEEM)).toBe(1);
    // The session token is on the phone in localStorage (ADR-0086), the attempt is gone.
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-9");
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(
      "cleaner@"
    );
    expect("indexedDB" in window).toBe(false);
  });

  it("redeems once under StrictMode", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    const spy = routeFetch({
      [REDEEM]: () => json(200, loginBody({ sessionToken: "s-9" })),
    });
    render(
      <StrictMode>
        <JanitorApp />
      </StrictMode>
    );
    await screen.findByRole("heading", { name: "Today" });
    expect(countCalls(spy, REDEEM)).toBe(1);
  });

  // The crafted-link tests: someone sends a signed-in cleaner a /continue link
  // with their own challenge and this app's registered return address, so the
  // browser lands here carrying a code nobody on this phone asked for.
  describe("a crafted sign-in link", () => {
    it("cannot sign in a phone that never started a sign-in: no request, no session, address cleaned", async () => {
      comeBackWith("?code=attacker-code-0123456789&state=attackers-state-0123");
      const spy = routeFetch({});
      render(<JanitorApp />);

      await screen.findByRole("heading", { name: "Sign in to Janitor" });
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
      expect(window.location.href).not.toMatch(RE_HAS_CODE);
      expect(window.localStorage.length).toBe(0);
    });

    it("cannot finish a different sign-in this tab started (state mismatch): no request, attempt dropped", async () => {
      pendingAttempt();
      comeBackWith("?code=attacker-code-0123456789&state=attackers-state-0123");
      const spy = routeFetch({});
      render(<JanitorApp />);

      expect(await screen.findByRole("status")).toHaveTextContent(
        "That sign-in did not finish"
      );
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
      expect(window.localStorage.length).toBe(0);
      expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
    });

    it("cannot replace the session of a cleaner who is already signed in", async () => {
      window.localStorage.setItem(SESSION_STORAGE_KEY, "s-3");
      pendingAttempt();
      comeBackWith("?code=attacker-code-0123456789&state=attackers-state-0123");
      const spy = routeFetch({
        [REFRESH]: () => json(200, loginBody({ sessionToken: "s-4" })),
      });
      render(<JanitorApp />);

      expect(
        await screen.findByRole("heading", { name: "Today" })
      ).toBeInTheDocument();
      expect(countCalls(spy, REDEEM)).toBe(0);
      expect(window.location.search).toBe("");
      expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
      // Only a refresh of the cleaner's own session may have changed the token.
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-4");
    });

    it("also cleans an error return, with no request", async () => {
      pendingAttempt();
      comeBackWith("?error=access_denied&state=state-value-0123456789");
      const spy = routeFetch({});
      render(<JanitorApp />);
      await screen.findByRole("heading", { name: "Sign in to Janitor" });
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
    });

    it("keeps unrelated query values while removing code and state", async () => {
      comeBackWith(
        "?utm_source=flyer&code=attacker-code-0123456789&state=zzzz"
      );
      routeFetch({});
      render(<JanitorApp />);
      await screen.findByRole("heading", { name: "Sign in to Janitor" });
      expect(window.location.search).toBe("?utm_source=flyer");
    });
  });

  it("goes back to sign-in with a plain sentence when the code was refused", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    routeFetch({ [REDEEM]: () => json(400, { detail: "expired" }) });
    render(<JanitorApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "did not finish or has expired"
    );
    expect(window.localStorage.length).toBe(0);
    expect(
      screen.getByRole("button", { name: "Sign in with Barrels" })
    ).toBeInTheDocument();
  });

  it("says plainly when the account has no Janitor access", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    routeFetch({ [REDEEM]: () => json(403, { detail: "No access" }) });
    render(<JanitorApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      RE_ASK_YOUR_SUPERVISOR
    );
    expect(window.localStorage.length).toBe(0);
  });

  it("calls nothing when the build has no API address", async () => {
    env.API_URL = null;
    const spy = routeFetch({});
    render(<JanitorApp />);

    expect(await screen.findByText(RE_NOT_CONNECTED)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("never calls the old email-code routes", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
    });
    render(<JanitorApp />);
    await screen.findByRole("heading", { name: "Today" });
    for (const [request] of spy.mock.calls) {
      expect(new URL(request.url).pathname).not.toContain("email-code");
    }
  });
});

describe("Janitor Today", () => {
  it("asks for today's shifts and visits once signed in, with no issue numbers on screen", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
      "GET /api/v1/janitorial/me/shift-assignments": () => json(200, []),
      "GET /api/v1/janitorial/me/visits": () => json(200, []),
    });
    render(<JanitorApp />);

    expect(await screen.findByText("No shift today")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(RE_ISSUE_NUMBER);
    expect(countCalls(spy, REFRESH)).toBe(1);
    expect(countCalls(spy, "GET /api/v1/janitorial/me/shift-assignments")).toBe(
      1
    );
  });
});

describe("Janitor Me", () => {
  it("shows who is signed in, lists what is coming, and signs out", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
      [LOGOUT]: () => new Response(null, { status: 204 }),
    });
    const go = vi
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);
    const navigate = vi.fn((_url: string) => {
      go.mockClear();
    });
    render(<JanitorApp navigate={navigate} />);

    const meTab = await screen.findByRole("button", { name: "Me" });
    expect(
      screen.getByRole("button", { name: "Today" }).getAttribute("aria-current")
    ).toBe("page");
    fireEvent.click(meTab);

    expect(meTab.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "Me" })).toBeInTheDocument();
    expect(screen.getByText("Test Cleaner")).toBeInTheDocument();
    expect(screen.getByText("cleaner@example.test")).toBeInTheDocument();
    // The shared Me tab (packages/pwa-kit) is on screen: the
    // sections, with no payslip section for a contractor cleaner.
    // Clock-in is hidden until cleaners have one of their own (#2892): the HR
    // clock would refuse them.
    expect(
      screen.queryByRole("region", { name: "Clock in or out" })
    ).toBeNull();
    expect(
      screen.getByRole("region", { name: "My roster" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Payslips" })).toBeNull();
    expect(document.body.textContent).not.toMatch(RE_ISSUE_NUMBER);

    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    // Online, Sign out goes on to auth.barrels.gd, which can end the Barrels
    // account session on this phone too.
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    await new Promise<void>((resolve) => setTimeout(resolve));
    expect(go).not.toHaveBeenCalled();
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.pathname).toBe("/signed-out");
    expect(url.searchParams.get("app")).toBe("janitor");
    expect(url.searchParams.get("device")).toBe("1");
    expect(countCalls(spy, LOGOUT)).toBe(1);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(FRESH_SIGN_IN_KEY)).toBe("1");
  });

  it("asks auth for a fresh credential (prompt=login) after an offline Sign out, until the next sign-in lands", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
      [LOGOUT]: () => new Response(null, { status: 204 }),
    });
    const navigate = vi.fn();
    render(<JanitorApp navigate={navigate} />);
    fireEvent.click(await screen.findByRole("button", { name: "Me" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    const signIn = await screen.findByRole("button", {
      name: "Sign in with Barrels",
    });
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(signIn).toBeEnabled());
    fireEvent.click(signIn);
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("prompt")).toBe("login");

    // The return signs in and clears the flag.
    const attempt = JSON.parse(
      window.sessionStorage.getItem(PENDING_KEY) ?? "{}"
    );
    cleanup();
    comeBackWith(`?code=one-use-code-0123456789&state=${attempt.state}`);
    routeFetch({
      [REDEEM]: () => json(200, loginBody({ sessionToken: "s-9" })),
    });
    render(<JanitorApp />);
    await screen.findByRole("heading", { name: "Today" });
    expect(window.localStorage.getItem(FRESH_SIGN_IN_KEY)).toBeNull();
  });

  it("returns to sign-in with a notice when the kept session was ended", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    routeFetch({ [REFRESH]: () => json(401, { detail: "no" }) });
    render(<JanitorApp />);

    expect(
      await screen.findByRole("heading", { name: "Sign in to Janitor" })
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(RE_SESSION_ENDED);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  describe("when a renewal answers for somebody else", () => {
    const first = loginBody({ accessExpiresInMs: 1000, sessionToken: "s-2" });
    const second = loginBody({ sessionToken: "s-4" });
    const SECOND_ID = "11111111-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
    const KEPT = `janitor.work.${first.user.id}`;

    /** The first person's window, with one scan waiting and a label just opened. */
    function open(beforeSecond: () => void = () => undefined) {
      window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
      const storedAt = new Date().toISOString();
      const job = {
        key: "k",
        kind: "scan",
        ownerId: first.user.id,
        payload: { qrToken: "v1.a7.sig", type: "scan" },
        status: "pending",
        storedAt,
      };
      window.localStorage.setItem(KEPT, JSON.stringify([job]));
      keepLabelFromPath("/a/v1.a7.sig");
      const user = {
        ...second.user,
        full_name: "Second Cleaner",
        id: SECOND_ID,
      };
      // The third answer is for a second window.
      const logins = [first, { ...second, user }, { ...second, user }];
      const spy = routeFetch({
        [LOGOUT]: () => new Response(null, { status: 204 }),
        [REFRESH]: () => {
          if (logins.length === 2) {
            beforeSecond();
          }
          return json(200, logins.shift());
        },
      });
      const navigate = vi.fn();
      render(<JanitorApp navigate={navigate} />);
      return { navigate, spy };
    }

    it("closes the first person's screens and says what going on deletes", async () => {
      open();
      expect(await screen.findByText(RE_SECOND_SIGNED_IN)).toBeInTheDocument();
      expect(screen.getByText(RE_WAITING_OF_FIRST)).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Today" })).toBeNull();
      expect(screen.queryByRole("navigation")).toBeNull();
      expect(takePendingLabel()).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Go on as Second Cleaner" })
      );
      fireEvent.click(await screen.findByRole("button", { name: "Me" }));
      expect(await screen.findByText("Second Cleaner")).toBeInTheDocument();
      expect(window.localStorage.getItem(KEPT)).toBeNull();
    });

    it("keeps the first person's work while the other one's own window hears of the sign-out", async () => {
      const { navigate } = open();
      const signOut = await screen.findByRole("button", {
        name: "Sign Second Cleaner out",
      });
      const kept = window.localStorage.getItem(KEPT) ?? "";
      const other = render(<JanitorApp navigate={vi.fn()} />);
      const theirs = within(other.container);
      expect(
        await theirs.findByRole("heading", { name: "Today" })
      ).toBeInTheDocument();
      // Made in the first window after the second person had come in.
      window.localStorage.setItem(KEPT, kept);
      fireEvent.click(signOut);
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      // jsdom has one window; a browser tells the others of the removed token.
      act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", { key: SESSION_STORAGE_KEY })
        );
      });
      expect(
        await theirs.findByRole("heading", { name: "Sign in to Janitor" })
      ).toBeInTheDocument();
      expect(window.localStorage.getItem(KEPT)).toBe(kept);
    });

    it("asks again when work came in after the screen had said how much", async () => {
      const theirs = `janitor.work.${SECOND_ID}`;
      const { navigate, spy } = open();
      const button = await screen.findByRole("button", {
        name: "Sign Second Cleaner out",
      });
      expect(screen.queryByText(RE_WAITING_OF_SECOND)).toBeNull();
      // Reported in the second person's own window, after this screen was up.
      const [job] = JSON.parse(window.localStorage.getItem(KEPT) ?? "[]");
      window.localStorage.setItem(
        theirs,
        JSON.stringify([{ ...job, key: "later", ownerId: SECOND_ID }])
      );
      fireEvent.click(button);
      expect(await screen.findByText(RE_WAITING_OF_SECOND)).toBeInTheDocument();
      expect(countCalls(spy, LOGOUT)).toBe(0);
      expect(window.localStorage.getItem(theirs)).toContain("later");
      fireEvent.click(button);
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(window.localStorage.getItem(theirs)).toBeNull();
    });

    it("asks again before going on deletes more than it said", async () => {
      open();
      const button = await screen.findByRole("button", {
        name: "Go on as Second Cleaner",
      });
      const [job] = JSON.parse(window.localStorage.getItem(KEPT) ?? "[]");
      window.localStorage.setItem(
        KEPT,
        JSON.stringify([job, { ...job, key: "later" }])
      );
      fireEvent.click(button);
      expect(await screen.findByText(RE_TWO_OF_FIRST)).toBeInTheDocument();
      expect(window.localStorage.getItem(KEPT)).toContain("later");
      fireEvent.click(button);
      await waitFor(() => expect(window.localStorage.getItem(KEPT)).toBeNull());
    });

    it("says what signing the other one out deletes, and deletes only that", async () => {
      const theirs = `janitor.work.${SECOND_ID}`;
      const { navigate, spy } = open(() => {
        const [job] = JSON.parse(window.localStorage.getItem(KEPT) ?? "[]");
        window.localStorage.setItem(
          theirs,
          JSON.stringify([{ ...job, ownerId: SECOND_ID }])
        );
      });
      expect(await screen.findByText(RE_WAITING_OF_SECOND)).toBeInTheDocument();
      fireEvent.click(
        await screen.findByRole("button", { name: "Sign Second Cleaner out" })
      );
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(countCalls(spy, LOGOUT)).toBe(1);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
      expect(window.localStorage.getItem(theirs)).toBeNull();
      expect(window.localStorage.getItem(KEPT)).toContain("v1.a7.sig");
    });
  });

  it("offers a retry when there is no signal while resuming", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    let offline = true;
    routeFetch({
      [REFRESH]: () =>
        offline
          ? Promise.reject(new TypeError("offline"))
          : json(200, loginBody({ sessionToken: "s-3" })),
    });
    render(<JanitorApp />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No answer from Barrels"
    );
    offline = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(
      await screen.findByRole("heading", { name: "Today" })
    ).toBeInTheDocument();
  });
});
