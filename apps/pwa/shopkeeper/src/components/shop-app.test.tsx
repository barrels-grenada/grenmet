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
import { BUSINESS_STORAGE_KEY, SESSION_STORAGE_KEY } from "@/lib/session";
import { countCalls, json, loginBody, routeFetch } from "@/test/shop-fetch";

// The API origin is set for these tests; the real env reads a build-time value.
vi.mock("@/env", () => ({
  env: {
    SITE_URL: "https://shopkeeper.barrels.gd",
    API_URL: "https://api.example.test",
  },
}));

const START = "POST /api/v1/auth/apps/shopkeeper/email-code/start";
const VERIFY = "POST /api/v1/auth/apps/shopkeeper/email-code/verify";
const ORGS = "GET /api/v1/commerce/me/organisations";
const PRODUCTS = "GET /api/v1/commerce/org/products";
const FAVOURITES = "GET /api/v1/commerce/org/favourites";
const SETTINGS = "GET /api/v1/commerce/org/settings";
const REFRESH = "POST /api/v1/auth/sessions/refresh";

const HARBOUR_SHOP = /Harbour Shop/u;
const RE_AUTHENTICATOR = /Authenticator code/u;
const RE_AUTHENTICATOR_PROMPT =
  /code from your authenticator app \(or a recovery code\)/u;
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

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe("Shop Keeper screens", () => {
  it("shows sign-in first and calls nothing when no one is signed in", async () => {
    const spy = routeFetch({});
    render(<ShopApp />);

    expect(
      await screen.findByRole("heading", { name: "Sign in to Shop Keeper" })
    ).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("signs in with an emailed code, picks a business and opens the till with its favourites", async () => {
    const spy = routeFetch({
      [START]: () => json(200, { ok: true }),
      [VERIFY]: () =>
        json(200, loginBody({ email: EMAIL, sessionToken: "s-1" })),
      [ORGS]: () => json(200, [SHOP]),
      [PRODUCTS]: () => json(200, PRODUCT_PAGE),
      [FAVOURITES]: () => json(200, PRODUCT_PAGE),
      [SETTINGS]: () => json(200, SETTINGS_BODY),
    });
    render(<ShopApp />);

    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: EMAIL },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    fireEvent.change(await screen.findByLabelText("Code from the email"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    fireEvent.click(await screen.findByRole("button", { name: HARBOUR_SHOP }));

    expect(await screen.findByText("Milk 1L")).toBeInTheDocument();
    expect(screen.getByText("XCD 12.50")).toBeInTheDocument();
    expect(countCalls(spy, PRODUCTS)).toBe(1);
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-1");
    expect(window.sessionStorage.getItem(BUSINESS_STORAGE_KEY)).toBe(SHOP.id);
  });

  it("asks for the authenticator code, and focuses it, when the server says it is missing", async () => {
    routeFetch({
      [START]: () => json(200, { ok: true }),
      [VERIFY]: () =>
        json(400, {
          detail: "Two-factor authentication code required or invalid",
        }),
    });
    render(<ShopApp />);
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: EMAIL },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    fireEvent.change(await screen.findByLabelText("Code from the email"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      RE_AUTHENTICATOR_PROMPT
    );
    expect(screen.getByLabelText(RE_AUTHENTICATOR)).toHaveFocus();
  });

  it("sends the authenticator code with the emailed code when one is typed", async () => {
    const spy = routeFetch({
      [START]: () => json(200, { ok: true }),
      [VERIFY]: () =>
        json(200, loginBody({ email: EMAIL, sessionToken: "s-3" })),
      [ORGS]: () => json(200, [SHOP]),
    });
    render(<ShopApp />);
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: EMAIL },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    fireEvent.change(await screen.findByLabelText("Code from the email"), {
      target: { value: "123456" },
    });
    fireEvent.change(screen.getByLabelText(RE_AUTHENTICATOR), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("button", { name: HARBOUR_SHOP });
    const verify = spy.mock.calls.find(([request]) =>
      request.url.endsWith("/apps/shopkeeper/email-code/verify")
    )?.[0];
    expect(await verify?.clone().json()).toEqual({
      email: EMAIL,
      code: "123456",
      totp_code: "654321",
    });
  });

  it("says the account has no access yet when the server refuses the sign-in", async () => {
    routeFetch({
      [START]: () => json(200, { ok: true }),
      [VERIFY]: () => json(403, { detail: "No access to this app" }),
    });
    render(<ShopApp />);
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: EMAIL },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    fireEvent.change(await screen.findByLabelText("Code from the email"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "doesn't have access to Shop Keeper yet"
    );
  });

  it("keeps everything out of localStorage and IndexedDB", async () => {
    routeFetch({
      [START]: () => json(200, { ok: true }),
      [VERIFY]: () =>
        json(200, loginBody({ email: EMAIL, sessionToken: "s-2" })),
      [ORGS]: () => json(200, [SHOP]),
      [PRODUCTS]: () => json(200, PRODUCT_PAGE),
      [FAVOURITES]: () => json(200, PRODUCT_PAGE),
      [SETTINGS]: () => json(200, SETTINGS_BODY),
    });
    render(<ShopApp />);
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: EMAIL },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    fireEvent.change(await screen.findByLabelText("Code from the email"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: HARBOUR_SHOP }));
    await screen.findByText("Milk 1L");

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBeGreaterThan(0);
    expect("indexedDB" in window).toBe(false);
  });

  it("opens a business chosen earlier in this tab after a reload", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, "s-3");
    window.sessionStorage.setItem(BUSINESS_STORAGE_KEY, SHOP.id);
    const spy = routeFetch({
      // A reload keeps only the session token: the first call renews the access token.
      [REFRESH]: () =>
        json(200, loginBody({ email: EMAIL, sessionToken: "s-4" })),
      [ORGS]: () => json(200, [SHOP]),
      [PRODUCTS]: () => json(200, PRODUCT_PAGE),
      [FAVOURITES]: () => json(200, PRODUCT_PAGE),
      [SETTINGS]: () => json(200, SETTINGS_BODY),
    });
    render(<ShopApp />);

    expect(await screen.findByText("Milk 1L")).toBeInTheDocument();
    expect(countCalls(spy, ORGS)).toBe(1);
  });

  it("refreshes a saved session once when React runs the start-up twice", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, "s-3");
    window.sessionStorage.setItem(BUSINESS_STORAGE_KEY, SHOP.id);
    const spy = routeFetch({
      [REFRESH]: () =>
        json(200, loginBody({ email: EMAIL, sessionToken: "s-4" })),
      [ORGS]: () => json(200, [SHOP]),
      [PRODUCTS]: () => json(200, PRODUCT_PAGE),
      [FAVOURITES]: () => json(200, PRODUCT_PAGE),
      [SETTINGS]: () => json(200, SETTINGS_BODY),
    });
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
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, "old");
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
      expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    );
  });
});
