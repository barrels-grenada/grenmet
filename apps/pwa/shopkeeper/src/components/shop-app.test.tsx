// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShopApp } from "@/components/shop-app";
import {
  BUSINESS_STORAGE_KEY,
  FRESH_SIGN_IN_KEY,
  SESSION_STORAGE_KEY,
} from "@/lib/session";
import { countCalls, json, loginBody, routeFetch } from "@/test/shop-fetch";

// The API origin is set for these tests; the real env reads a build-time value.
vi.mock("@/env", () => ({
  env: {
    SITE_URL: "https://shopkeeper.barrels.gd",
    API_URL: "https://api.example.test",
    AUTH_URL: "https://auth.example.test",
  },
}));

const REDEEM = "POST /api/v1/auth/apps/shopkeeper/handoff/redeem";
const LOGOUT = "POST /api/v1/auth/sessions/logout";
const PENDING_KEY = "barrels:sign-in:pending";
const RE_HAS_CODE = /code=/u;
const ORGS = "GET /api/v1/commerce/me/organisations";
const PRODUCTS = "GET /api/v1/commerce/org/products";
const FAVOURITES = "GET /api/v1/commerce/org/favourites";
const SETTINGS = "GET /api/v1/commerce/org/settings";
const REFRESH = "POST /api/v1/auth/sessions/refresh";

const HARBOUR_SHOP = /Harbour Shop/u;
const EMAIL = "till@example.test";
const SHOP = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Shop",
  role: "owner",
};
const SETTINGS_BODY = {
  vat_registered: false,
  standard_rate_bp: 1500,
  vat_registration_number: null,
};
const PRODUCT_PAGE = {
  data: [
    {
      id: "9f1e2d3c-4b5a-4698-8a7b-6c5d4e3f2a1b",
      name: "Milk 1L",
      base_unit: "each",
      zero_rated: false,
      favourite_position: null,
      current_price: {
        id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
        product_id: "9f1e2d3c-4b5a-4698-8a7b-6c5d4e3f2a1b",
        amount_minor: 1250,
        currency: "XCD",
        effective_from: "2026-12-01T00:00:00Z",
        created_at: "2026-12-01T00:00:00Z",
      },
      created_at: "2026-12-01T00:00:00Z",
    },
  ],
  count: 1,
  page: 1,
  size: 50,
};

const TILL_ROUTES = {
  [REFRESH]: () => json(200, loginBody({ email: EMAIL, sessionToken: "s-4" })),
  [ORGS]: () => json(200, [SHOP]),
  [PRODUCTS]: () => json(200, PRODUCT_PAGE),
  [FAVOURITES]: () => json(200, PRODUCT_PAGE),
  [SETTINGS]: () => json(200, SETTINGS_BODY),
};

function signInAlready() {
  window.localStorage.setItem(SESSION_STORAGE_KEY, "s-3");
  window.localStorage.setItem(BUSINESS_STORAGE_KEY, SHOP.id);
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
  window.history.replaceState(null, "", `/${query}`);
}

beforeEach(() => {
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true })
  );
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
  window.history.replaceState(null, "", "/");
});

describe("Shop Keeper sign-in at auth.barrels.gd", () => {
  it("shows one button and no form, and calls nothing when no one is signed in", async () => {
    const spy = routeFetch({});
    render(<ShopApp />);

    expect(
      await screen.findByRole("heading", { name: "Sign in to Shop Keeper" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("sweeps expired sale and void records at app start and keeps fresh ones", async () => {
    const old = JSON.stringify({ savedAt: Date.now() - 25 * 60 * 60 * 1000 });
    const fresh = JSON.stringify({ savedAt: Date.now() - 1000 });
    window.localStorage.setItem("shopkeeper.sale.u-1.b-1", old);
    window.localStorage.setItem("shopkeeper.void.u-1.b-1.s-1", old);
    window.localStorage.setItem("shopkeeper.sale.u-2.b-2", fresh);
    routeFetch({});
    render(<ShopApp />);
    await screen.findByRole("heading", { name: "Sign in to Shop Keeper" });
    expect(Object.keys(window.localStorage)).toEqual([
      "shopkeeper.sale.u-2.b-2",
    ]);
  });

  it("sends the browser to auth with a challenge and the exact return address, and nothing secret in the link", async () => {
    // A tracking query on the page must not leak into the registered return address.
    window.history.replaceState(null, "", "/?utm_source=flyer");
    const spy = routeFetch({});
    const navigate = vi.fn();
    render(<ShopApp navigate={navigate} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in with Barrels" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));

    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.pathname).toBe("/continue");
    expect(url.searchParams.get("app")).toBe("shopkeeper");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toHaveLength(43);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${window.location.origin}/`
    );
    // A normal sign-in does not ask for a fresh credential.
    expect(url.searchParams.has("prompt")).toBe(false);
    const stored = JSON.parse(
      window.sessionStorage.getItem(PENDING_KEY) ?? "{}"
    );
    expect(url.searchParams.get("state")).toBe(stored.state);
    expect(url.toString()).not.toContain(stored.verifier);
    expect(spy).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
  });

  it("redeems the code with the verifier, cleans the address first, then opens the till", async () => {
    const { state, verifier } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    let addressWhenRedeeming = "unset";
    let redeemBody: Record<string, unknown> = {};
    const spy = routeFetch({
      [REDEEM]: async (request) => {
        addressWhenRedeeming = window.location.search;
        redeemBody = (await request.json()) as Record<string, unknown>;
        return json(200, loginBody({ email: EMAIL, sessionToken: "s-1" }));
      },
      ...TILL_ROUTES,
    });
    render(<ShopApp />);

    fireEvent.click(await screen.findByRole("button", { name: HARBOUR_SHOP }));
    expect(await screen.findByText("Milk 1L")).toBeInTheDocument();
    expect(screen.getByText("XCD 12.50")).toBeInTheDocument();

    expect(addressWhenRedeeming).toBe("");
    expect(window.location.href).not.toMatch(RE_HAS_CODE);
    expect(redeemBody).toEqual({
      code: "one-use-code-0123456789",
      code_verifier: verifier,
      redirect_uri: `${window.location.origin}/`,
      state,
    });
    expect(countCalls(spy, REDEEM)).toBe(1);
    expect(countCalls(spy, PRODUCTS)).toBe(1);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-1");
    expect(window.localStorage.getItem(BUSINESS_STORAGE_KEY)).toBe(SHOP.id);
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it("redeems once under StrictMode", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    const spy = routeFetch({
      [REDEEM]: () =>
        json(200, loginBody({ email: EMAIL, sessionToken: "s-9" })),
      [ORGS]: () => json(200, [SHOP]),
    });
    render(
      <StrictMode>
        <ShopApp />
      </StrictMode>
    );
    await screen.findByRole("button", { name: HARBOUR_SHOP });
    expect(countCalls(spy, REDEEM)).toBe(1);
  });

  // The crafted-link tests: someone sends a signed-in member a /continue link
  // with their own challenge and this app's registered return address, so the
  // browser lands here carrying a code nobody on this phone asked for.
  describe("a crafted sign-in link", () => {
    it("cannot sign in a phone that never started a sign-in: no request, no session, address cleaned", async () => {
      comeBackWith("?code=attacker-code-0123456789&state=attackers-state-0123");
      const spy = routeFetch({});
      render(<ShopApp />);

      await screen.findByRole("heading", { name: "Sign in to Shop Keeper" });
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
      expect(window.location.href).not.toMatch(RE_HAS_CODE);
      expect(window.localStorage.length).toBe(0);
      expect(
        screen.getByRole("button", { name: "Sign in with Barrels" })
      ).toBeInTheDocument();
    });

    it("cannot finish a different sign-in this tab started (state mismatch): no request, attempt dropped", async () => {
      pendingAttempt();
      comeBackWith("?code=attacker-code-0123456789&state=attackers-state-0123");
      const spy = routeFetch({});
      render(<ShopApp />);

      expect(await screen.findByRole("status")).toHaveTextContent(
        "That sign-in did not finish"
      );
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
      expect(window.localStorage.length).toBe(0);
      expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
    });

    it("cannot replace the session of a member who is already signed in", async () => {
      signInAlready();
      pendingAttempt();
      comeBackWith("?code=attacker-code-0123456789&state=attackers-state-0123");
      const spy = routeFetch(TILL_ROUTES);
      render(<ShopApp />);

      expect(await screen.findByText("Milk 1L")).toBeInTheDocument();
      expect(countCalls(spy, REDEEM)).toBe(0);
      expect(window.location.search).toBe("");
      expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
      // Only a refresh of the member's own session may have changed the token.
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-4");
    });

    it("also cleans an error return, with no request", async () => {
      pendingAttempt();
      comeBackWith("?error=access_denied&state=state-value-0123456789");
      const spy = routeFetch({});
      render(<ShopApp />);
      await screen.findByRole("heading", { name: "Sign in to Shop Keeper" });
      expect(spy).not.toHaveBeenCalled();
      expect(window.location.search).toBe("");
    });

    it("is cleaned from the address even when sessionStorage is blocked", async () => {
      comeBackWith("?code=one-use-code-0123456789&state=x");
      const spy = routeFetch({});
      vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
        throw new Error("blocked");
      });
      render(<ShopApp />);
      await screen.findByRole("heading", { name: "Sign in to Shop Keeper" });
      expect(window.location.search).toBe("");
      expect(spy).not.toHaveBeenCalled();
    });

    it("keeps unrelated query values while removing code and state", async () => {
      comeBackWith(
        "?utm_source=flyer&code=attacker-code-0123456789&state=zzzz"
      );
      routeFetch({});
      render(<ShopApp />);
      await screen.findByRole("heading", { name: "Sign in to Shop Keeper" });
      expect(window.location.search).toBe("?utm_source=flyer");
    });
  });

  it("goes back to sign-in with a plain sentence when the code was refused", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    routeFetch({ [REDEEM]: () => json(400, { detail: "expired" }) });
    render(<ShopApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "did not finish or has expired"
    );
    expect(window.localStorage.length).toBe(0);
    expect(
      screen.getByRole("button", { name: "Sign in with Barrels" })
    ).toBeInTheDocument();
  });

  it("says the account has no access yet when the redeem is refused with 403", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    routeFetch({ [REDEEM]: () => json(403, { detail: "No access" }) });
    render(<ShopApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "doesn't have access to Shop Keeper yet"
    );
    expect(window.localStorage.length).toBe(0);
  });

  it("sends Sign out on to auth.barrels.gd, which can end the Barrels account session on this phone", async () => {
    signInAlready();
    routeFetch({ ...TILL_ROUTES, [LOGOUT]: () => json(200, {}) });
    const go = vi
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);
    const navigate = vi.fn((_url: string) => {
      go.mockClear();
    });
    render(<ShopApp navigate={navigate} />);
    await screen.findByText("Milk 1L");
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    await new Promise<void>((resolve) => setTimeout(resolve));
    expect(go).not.toHaveBeenCalled();
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.pathname).toBe("/signed-out");
    expect(url.searchParams.get("app")).toBe("shopkeeper");
    expect(url.searchParams.get("device")).toBe("1");
    // The app's own session is gone, and the next sign-in is flagged.
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(FRESH_SIGN_IN_KEY)).toBe("1");
  });

  it("asks auth for a fresh credential (prompt=login) after Sign out, until the next sign-in lands", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    signInAlready();
    routeFetch({ ...TILL_ROUTES, [LOGOUT]: () => json(200, {}) });
    const navigate = vi.fn();
    render(<ShopApp navigate={navigate} />);
    await screen.findByText("Milk 1L");
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    const signIn = await screen.findByRole("button", {
      name: "Sign in with Barrels",
    });
    // Offline the sign-in site would open as the browser's own error page.
    expect(signIn).toBeDisabled();
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(signIn).toBeEnabled());
    fireEvent.click(signIn);
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("prompt")).toBe("login");
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();

    // The return signs in and clears the flag.
    const attempt = JSON.parse(
      window.sessionStorage.getItem(PENDING_KEY) ?? "{}"
    );
    cleanup();
    comeBackWith(`?code=one-use-code-0123456789&state=${attempt.state}`);
    routeFetch({
      [REDEEM]: () =>
        json(200, loginBody({ email: EMAIL, sessionToken: "s-9" })),
      [ORGS]: () => json(200, [SHOP]),
    });
    render(<ShopApp />);
    await screen.findByRole("button", { name: HARBOUR_SHOP });
    expect(window.localStorage.getItem(FRESH_SIGN_IN_KEY)).toBeNull();
  });

  it("keeps a stored session across a restart and never calls the old email-code routes", async () => {
    signInAlready();
    const spy = routeFetch(TILL_ROUTES);
    render(<ShopApp />);
    expect(await screen.findByText("Milk 1L")).toBeInTheDocument();
    expect(countCalls(spy, ORGS)).toBe(1);
    for (const [request] of spy.mock.calls) {
      expect(new URL(request.url).pathname).not.toContain("email-code");
    }
  });

  it("refreshes a saved session once when React runs the start-up twice", async () => {
    signInAlready();
    const spy = routeFetch(TILL_ROUTES);
    // StrictMode runs effects twice in development; two sessions would send the
    // same token twice, which the server treats as a replay (#3047).
    render(
      <StrictMode>
        <ShopApp />
      </StrictMode>
    );

    expect(await screen.findByText("Milk 1L")).toBeInTheDocument();
    expect(countCalls(spy, REFRESH)).toBe(1);
  });

  it("returns to sign-in with a notice when the saved session has ended", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "old");
    routeFetch({
      [ORGS]: () => json(401, { detail: "no" }),
      [REFRESH]: () => json(401, { detail: "no" }),
    });
    render(<ShopApp />);

    expect(
      await screen.findByText(
        "Your Shop Keeper session has ended. Sign in again."
      )
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    );
  });
});
