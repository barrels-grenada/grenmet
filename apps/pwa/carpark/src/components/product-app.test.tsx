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
const OVERVIEW = "GET /api/v1/carpark/org/overview";
const RE_BUSINESS = /Harbour Business/u;
const RE_ENDED = /session has ended/u;
const BUSINESS = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Business",
  role: "owner",
};

function routes(overrides: Routes = {}) {
  return routeFetch({
    [ORGS]: () => json(200, [BUSINESS]),
    [OVERVIEW]: () =>
      json(200, {
        organisation_id: BUSINESS.id,
        organisation_name: BUSINESS.name,
      }),
    [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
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

  it("opens the chosen business and names it in the request", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const asked: (string | null)[] = [];
    routes({
      [OVERVIEW]: (request) => {
        asked.push(request.headers.get("X-Barrels-Organisation"));
        return json(200, {
          organisation_id: BUSINESS.id,
          organisation_name: BUSINESS.name,
        });
      },
    });
    render(<ProductApp />);
    fireEvent.click(await screen.findByRole("button", { name: RE_BUSINESS }));
    expect(
      await screen.findByRole("heading", { level: 1, name: BUSINESS.name })
    ).toBeInTheDocument();
    expect(asked).toEqual([BUSINESS.id]);
  });

  it("offers another try when the first screen does not load", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    window.localStorage.setItem(BUSINESS_STORAGE_KEY, BUSINESS.id);
    let tries = 0;
    routes({
      [OVERVIEW]: () => {
        tries += 1;
        return tries === 1
          ? json(403, { detail: "no" })
          : json(200, {
              organisation_id: BUSINESS.id,
              organisation_name: BUSINESS.name,
            });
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
