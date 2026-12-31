// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProductApp } from "@/components/product-app";
import { BUSINESS_STORAGE_KEY, SESSION_STORAGE_KEY } from "@/lib/session";
import type { Routes } from "@/test/product-fetch";
import { json, loginBody, routeFetch } from "@/test/product-fetch";

vi.mock("@/env", () => ({
  env: {
    API_URL: "https://api.example.test",
    AUTH_URL: "https://auth.example.test",
    SITE_URL: "https://park.barrels.gd",
  },
}));

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const ORGS = "GET /api/v1/carpark/me/organisations";
const LIST = "GET /api/v1/carpark/org/car-parks";
const RE_BUSINESS = /Harbour Business/u;
const RE_SIGNED_IN_AS = /^Signed in as \S+@\S+$/u;
const RE_ENDED = /session has ended/u;
const BUSINESS = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Business",
  role: "owner",
};
const NO_CAR_PARKS = {
  can_create: false,
  can_record: true,
  can_update: false,
  car_parks: [],
};

function routes(overrides: Routes = {}) {
  return routeFetch({
    [ORGS]: () => json(200, [BUSINESS]),
    [LIST]: () => json(200, NO_CAR_PARKS),
    [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
    ...overrides,
  });
}

beforeEach(() => {
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true })
  );
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Barrels Parking", () => {
  it("sends the browser to the sign-in site with a challenge", async () => {
    routes();
    const navigate = vi.fn();
    render(<ProductApp navigate={navigate} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in with Barrels" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.searchParams.get("app")).toBe("carpark");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
  });

  it("leaves from the sign-out question without another Back step", async () => {
    const signedIn = loginBody({ sessionToken: "s-2" });
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    window.localStorage.setItem(BUSINESS_STORAGE_KEY, BUSINESS.id);
    window.localStorage.setItem(
      `carpark.draft.${signedIn.user.id}.${BUSINESS.id}.new`,
      JSON.stringify({ savedAt: Date.now(), value: {} })
    );
    routes({ "POST /api/v1/auth/sessions/logout": () => json(200, {}) });
    const go = vi
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);
    const navigate = vi.fn();
    render(<ProductApp navigate={navigate} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out and delete it" })
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        "https://auth.example.test/signed-out?app=carpark&device=1"
      )
    );
    await new Promise<void>((resolve) => setTimeout(resolve));
    expect(go).not.toHaveBeenCalled();
  });

  it("opens the chosen business and names it in the request", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const asked: (string | null)[] = [];
    routes({
      [LIST]: (request) => {
        asked.push(request.headers.get("X-Barrels-Organisation"));
        return json(200, NO_CAR_PARKS);
      },
    });
    render(<ProductApp />);
    fireEvent.click(await screen.findByRole("button", { name: RE_BUSINESS }));
    expect(
      await screen.findByRole("heading", { level: 1, name: BUSINESS.name })
    ).toBeInTheDocument();
    expect(asked).toEqual([BUSINESS.id]);
    expect(screen.getByText(RE_SIGNED_IN_AS)).toBeInTheDocument();
  });

  it("offers another try when the first screen does not load", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    window.localStorage.setItem(BUSINESS_STORAGE_KEY, BUSINESS.id);
    let tries = 0;
    routes({
      [LIST]: () => {
        tries += 1;
        return tries === 1
          ? json(403, { detail: "no" })
          : json(200, NO_CAR_PARKS);
      },
    });
    render(<ProductApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: BUSINESS.name })
    ).toBeInTheDocument();
  });

  it("returns to sign-in when the server has ended the session", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    routes({ [REFRESH]: () => json(401, { detail: "no" }) });
    render(<ProductApp />);
    expect(await screen.findByText(RE_ENDED)).toBeInTheDocument();
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });
});
