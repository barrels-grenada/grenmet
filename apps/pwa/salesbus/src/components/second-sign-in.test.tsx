// @vitest-environment jsdom
// A second person signs in, in another window, while the first person's session
// is still stored on the phone.
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VanApp } from "@/components/van-app";
import { BUSINESS_STORAGE_KEY, SESSION_STORAGE_KEY } from "@/lib/session";
import type { Routes } from "@/test/van-fetch";
import { countCalls, json, loginBody, routeFetch } from "@/test/van-fetch";

vi.mock("@/env", () => ({
  env: {
    API_URL: "https://api.example.test",
    AUTH_URL: "https://auth.example.test",
    SITE_URL: "https://salesbus.barrels.gd",
  },
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const LOGOUT = "POST /api/v1/auth/sessions/logout";
const REDEEM = "POST /api/v1/auth/apps/salesbus/handoff/redeem";
const ORGS = "GET /api/v1/commerce/me/organisations";
const PENDING_KEY = "barrels:sign-in:pending";
const STATE = "state-value-0123456789";
const RE_BUSINESS = /Harbour Business/u;
const RE_STILL = /organiser@example\.test is still signed in on this phone/u;
const RE_SOMEBODY = /Somebody is still signed in on this phone/u;
const RE_NOT_FINISHED = /did not finish/u;
const RE_NO_CONNECTION = /No connection/u;
const RE_REPLACED = /Someone else signed in on this phone/u;

const BUSINESS = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Business",
  role: "owner",
};
const FIRST = loginBody({ accessToken: "access-first", sessionToken: "s-2" });
const SECOND = loginBody({
  accessToken: "access-second",
  email: "second@example.test",
  sessionToken: "s-second",
  userId: "11111111-1f2a-4b3c-8d4e-5f6a7b8c9d0e",
});

/** This window started a sign-in; the first person's session is on the phone. */
function comeBack(query = `?code=one-use-code-0123456789&state=${STATE}`) {
  window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
  window.localStorage.setItem(BUSINESS_STORAGE_KEY, BUSINESS.id);
  window.sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({ state: STATE, verifier: "v".repeat(43) })
  );
  window.history.replaceState(null, "", `/${query}`);
}

function routes(overrides: Routes = {}) {
  return routeFetch({
    [LOGOUT]: () => json(200, { message: "ok" }),
    [ORGS]: () => json(200, [BUSINESS]),
    [REDEEM]: () => json(200, SECOND),
    [REFRESH]: () => json(200, FIRST),
    ...overrides,
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("a second sign-in on a shared phone", () => {
  it("opens as the person who just signed in and ends the first session", async () => {
    comeBack();
    const ended: unknown[] = [];
    const askedAs: (string | null)[] = [];
    const spy = routes({
      [LOGOUT]: async (request) => {
        ended.push(await request.json());
        return json(200, { message: "ok" });
      },
      [ORGS]: (request) => {
        askedAs.push(request.headers.get("Authorization"));
        return json(200, [BUSINESS]);
      },
    });
    render(<VanApp />);

    // They choose a business themselves, as after any sign-in.
    await screen.findByRole("button", { name: RE_BUSINESS });
    expect(askedAs).toEqual(["Bearer access-second"]);
    expect(ended).toEqual([{ session_token: "s-1" }]);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
    expect(countCalls(spy, REFRESH)).toBe(0);
  });

  it.each([
    [
      "expired or already used",
      () => json(400, { detail: "no" }),
      RE_NOT_FINISHED,
    ],
    [
      "without a connection",
      () => Promise.reject(new TypeError("offline")),
      RE_NO_CONNECTION,
    ],
  ])(
    "says so at sign-in when it is refused: %s",
    async (_why, redeem, words) => {
      comeBack();
      const spy = routes({ [REDEEM]: redeem });
      render(<VanApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(words);
      expect(
        screen.getByRole("button", { name: "Sign in with Barrels" })
      ).toBeInTheDocument();
      // Nobody was signed out either: the first person's own window goes on.
      expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-2");
      expect(countCalls(spy, LOGOUT)).toBe(0);
    }
  );

  it("says so when the sign-in site sends this window's own attempt back refused", async () => {
    comeBack(`?error=access_denied&state=${STATE}`);
    const spy = routes();
    render(<VanApp />);

    expect(await screen.findByText(RE_NOT_FINISHED)).toBeInTheDocument();
    expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
    expect(countCalls(spy, REDEEM)).toBe(0);
  });

  it("offers to sign the first person out after a failed sign-in", async () => {
    comeBack();
    const spy = routes({ [REDEEM]: () => json(400, { detail: "no" }) });
    render(<VanApp navigate={vi.fn()} />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Sign organiser@example.test out",
      })
    );
    await waitFor(() => expect(screen.queryByText(RE_STILL)).toBeNull());
    expect(countCalls(spy, LOGOUT)).toBe(1);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("cannot name the first person without a connection, and still says so", async () => {
    comeBack();
    const offline = () => Promise.reject(new TypeError("offline"));
    routes({ [REDEEM]: offline, [REFRESH]: offline });
    render(<VanApp />);

    expect(
      await screen.findByRole("button", { name: "Sign them out" })
    ).toBeInTheDocument();
    expect(screen.getByText(RE_SOMEBODY)).toBeInTheDocument();
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-1");
  });

  it("says so when the window is reloaded before the sign-in is finished", async () => {
    comeBack();
    const spy = routes({
      [REDEEM]: () => new Promise<Response>(() => undefined),
    });
    const view = render(<VanApp />);
    view.unmount();
    render(<VanApp />);

    expect(await screen.findByText(RE_NOT_FINISHED)).toBeInTheDocument();
    expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
    expect(countCalls(spy, ORGS)).toBe(0);
  });

  it("signs nobody out for a button of the first person's window, and names who is here", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    let signedIn = FIRST;
    const spy = routes({ [REFRESH]: () => json(200, signedIn) });
    render(<VanApp navigate={vi.fn()} />);
    await screen.findByRole("button", { name: RE_BUSINESS });
    signedIn = SECOND;
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-second-0");
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(
      await screen.findByText(
        "Someone else signed in on this phone: second@example.test. Sign in again to go on."
      )
    ).toBeInTheDocument();
    expect(countCalls(spy, LOGOUT)).toBe(0);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
  });

  it("ignores the same address opened again", async () => {
    comeBack();
    routes();
    render(<VanApp />);
    await screen.findByRole("button", { name: RE_BUSINESS });
    cleanup();

    window.history.replaceState(
      null,
      "",
      `/?code=one-use-code-0123456789&state=${STATE}`
    );
    const spy = routes({ [REFRESH]: () => json(200, SECOND) });
    render(<VanApp />);
    await screen.findByRole("button", { name: RE_BUSINESS });
    expect(countCalls(spy, REDEEM)).toBe(0);
    expect(countCalls(spy, LOGOUT)).toBe(0);
    expect(window.location.search).toBe("");
  });

  it("tells the first person's window, which asks nothing as the second person", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const askedAs: (string | null)[] = [];
    const logins = [FIRST, SECOND];
    routes({
      [ORGS]: (request) => {
        askedAs.push(request.headers.get("Authorization"));
        // The second person signs in elsewhere, which ends this access token.
        window.localStorage.setItem(SESSION_STORAGE_KEY, "s-second");
        return json(401, { detail: "Sign in again" });
      },
      [REFRESH]: () => json(200, logins.shift()),
    });
    render(<VanApp />);

    expect(await screen.findByText(RE_REPLACED)).toBeInTheDocument();
    expect(askedAs).toEqual(["Bearer access-first"]);
    // The second person stays signed in in their own window.
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
  });

  it("does not open the first person's screen when their list comes too late", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    let answer: (response: Response) => void = () => undefined;
    let signedIn = FIRST;
    const spy = routes({
      [ORGS]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
      [REFRESH]: () => json(200, signedIn),
    });
    render(<VanApp navigate={vi.fn()} />);
    await waitFor(() => expect(countCalls(spy, ORGS)).toBe(1));
    signedIn = SECOND;
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-second-0");
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByText(RE_REPLACED);
    answer(json(200, [BUSINESS]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText(RE_REPLACED)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RE_BUSINESS })).toBeNull();
  });
});
