// @vitest-environment jsdom

import { AppTop } from "@barrelsgd/pwa-kit/components/app-top";
import { takeInstallPrompt } from "@barrelsgd/pwa-kit/lib/install-prompt";
import { installStateKey } from "@barrelsgd/pwa-kit/lib/install-state";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RECEIPT_MAY_DIFFER, Till } from "@/components/till";
import { INSTALL_APP_ID } from "@/lib/install-id";
import { parseLogin, ShopSession } from "@/lib/session";
import { finishSlide } from "@/test/sheet";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/shop-fetch";

const ONE_VOIDED = /1 voided/u;
const BREAD_TEXT = /Bread/u;
const AT_MOST_100 = /at most 100 different items/u;
const SHOWING_20 = /Showing 20 of 25 products/u;
const SEARCHABLE = /products are searchable/u;
const MILK_TILE = /^Milk 1L\s*XCD/u;
const BREAD_TILE = /^Bread\s*XCD/u;
const BOX_UNIT = /box/u;
const EACH_UNIT = /each/u;
const SIX_PACK = /six-pack/u;
const CHARGE_MILK = /Charge XCD 12.50/u;
const CHARGE = /Charge/u;
const EXACT = /Exact/u;
const MILK_1L = /^Milk 1L/u;
const MILK_AT_SIX = /^Milk 1L.*6\.00/u;
const ANY_MILK = /Milk/u;
const MYSTERY_TIN = /Mystery tin/u;
const NO_PRODUCT_MATCHES_THAT = /No product matches that/u;
const EMPTY_BASKET = "Open the basket, 0 items";
const NOTHING_IN_THE_BASKET_YET = /Nothing in the basket yet/u;
const RECEIPT_7 = /Receipt 7/u;
const YES_VOID = /Yes, void/u;
const NOT_SHARED = /receipt was not shared/u;
const HAS_NO_PRICE_YET = /has no price yet/u;

const PRODUCTS = "GET /api/v1/commerce/org/products";
const FAVOURITES = "GET /api/v1/commerce/org/favourites";
const SETTINGS = "GET /api/v1/commerce/org/settings";
const SALES = "POST /api/v1/commerce/org/sales";
const DAY = "GET /api/v1/commerce/org/sales";

const SHOP = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Shop",
  role: "owner" as const,
};
const USER_ID = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const ATTEMPT_KEY = `shopkeeper.sale.${USER_ID}.${SHOP.id}`;
const MILK_ID = "9f1e2d3c-4b5a-4698-8a7b-6c5d4e3f2a1b";
const BREAD_ID = "8e0d1c2b-3a49-4587-9a6b-5c4d3e2f1a0b";
const NOPRICE_ID = "7d6c5b4a-3948-4857-8a6b-1c2d3e4f5a6b";
const MILK_UNIT = "11111111-2222-4333-8444-555555555555";
const BREAD_UNIT = "66666666-7777-4888-8999-aaaaaaaaaaaa";

function product(id: string, name: string, priceMinor: number | null) {
  return {
    id,
    name,
    base_unit: "each",
    zero_rated: false,
    favourite_position: null,
    current_price:
      priceMinor === null
        ? null
        : {
            id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
            product_id: id,
            amount_minor: priceMinor,
            currency: "XCD",
            effective_from: "2026-12-01T00:00:00Z",
            created_at: "2026-12-01T00:00:00Z",
          },
    created_at: "2026-12-01T00:00:00Z",
  };
}

function page<T>(data: T[]) {
  return { data, count: data.length, page: 1, size: 200 };
}

const SWITCH_BUSINESS = /switch business/u;
const OTHER_AMOUNT = /Other amount/u;
const ONE_ITEM = "Open the basket, 1 item";
const ONE_MORE_MILK = "One more Milk 1L (each)";
const BASKET_KEPT = /Your basket was kept/u;
const MILK = product(MILK_ID, "Milk 1L", 1250);
const BREAD = product(BREAD_ID, "Bread", 400);
const NOPRICE = product(NOPRICE_ID, "Mystery tin", null);

function unitPage(productId: string, unitId: string) {
  return page([
    {
      id: unitId,
      product_id: productId,
      name: "each",
      units_per_unit: 1,
      barcode: null,
      created_at: "2026-12-01T00:00:00Z",
    },
  ]);
}

function receipt(overrides: Record<string, unknown> = {}) {
  return {
    id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    receipt_number: 7,
    kind: "sale",
    voids_sale_id: null,
    voided_by_sale_id: null,
    currency: "XCD",
    total_minor: 2900,
    vat_minor: 0,
    tendered_minor: 5000,
    change_minor: 2100,
    recorded_by: null,
    void_reason: null,
    sold_at: "2026-12-05T15:30:00Z",
    lines: [
      {
        line_number: 1,
        product_id: MILK_ID,
        product_unit_id: MILK_UNIT,
        description: "Milk 1L (each)",
        quantity: 2,
        unit_price_minor: 1250,
        catalogue_price_minor: 1250,
        line_total_minor: 2500,
        vat_rate_bp: 0,
        vat_minor: 0,
      },
      {
        line_number: 2,
        product_id: BREAD_ID,
        product_unit_id: BREAD_UNIT,
        description: "Bread (each)",
        quantity: 1,
        unit_price_minor: 400,
        catalogue_price_minor: 400,
        line_total_minor: 400,
        vat_rate_bp: 0,
        vat_minor: 0,
      },
    ],
    ...overrides,
  };
}

function dayBody(sales: unknown[], totalMinor: number, voidCount = 0) {
  return {
    date: "2026-12-05",
    sale_count: sales.length - voidCount,
    void_count: voidCount,
    total_minor: totalMinor,
    vat_minor: 0,
    data: sales,
    count: sales.length,
    page: 1,
    size: 100,
  };
}

/** The routes a till needs to open: favourites, products, settings and units. */
function catalogueRoutes(favourites = [MILK, BREAD]) {
  return {
    [FAVOURITES]: () => json(200, page(favourites)),
    [PRODUCTS]: () => json(200, page([MILK, BREAD, NOPRICE])),
    [SETTINGS]: () =>
      json(200, {
        vat_registered: false,
        standard_rate_bp: 1500,
        vat_registration_number: null,
      }),
    [`GET /api/v1/commerce/org/products/${MILK_ID}/units`]: () =>
      json(200, unitPage(MILK_ID, MILK_UNIT)),
    [`GET /api/v1/commerce/org/products/${BREAD_ID}/units`]: () =>
      json(200, unitPage(BREAD_ID, BREAD_UNIT)),
  };
}

/** The till under the app's own top line, which waits while a sale is pending. */
function TillWithTop({
  onPending,
  onSwitch,
  session,
}: {
  readonly onPending: ((pending: boolean) => void) | undefined;
  readonly onSwitch: () => void;
  readonly session: ShopSession;
}) {
  const [pending, setPending] = useState(false);
  const tell = useCallback(
    (next: boolean) => {
      setPending(next);
      onPending?.(next);
    },
    [onPending]
  );
  return (
    <Till
      business={SHOP}
      onPending={tell}
      session={session}
      top={(tabs) => (
        <AppTop
          app="Shop Keeper"
          business={SHOP.name}
          icon="store"
          notice={null}
          onSignOut={vi.fn()}
          onSwitch={onSwitch}
          person={null}
          question={null}
          tabs={tabs}
          wait={pending ? "Settle the sale in progress first." : null}
        />
      )}
    />
  );
}

function openTill(onPending?: (pending: boolean) => void) {
  const session = new ShopSession({ origin: ORIGIN, storage: null });
  session.adopt(parseLogin(loginBody({})));
  const onSwitch = vi.fn();
  const view = render(
    <TillWithTop onPending={onPending} onSwitch={onSwitch} session={session} />
  );
  return { onSwitch, unmount: view.unmount };
}

/** A person taps a button once it can be pressed; on the page it can still be off. */
async function tap(name: string | RegExp) {
  const button = () => screen.getByRole("button", { name });
  await waitFor(() => expect(button()).toBeEnabled());
  fireEvent.click(button());
}

function bodyOf(spy: ReturnType<typeof routeFetch>, key: string) {
  const [method, path] = key.split(" ");
  const call = spy.mock.calls.find(
    ([request]) =>
      request.method === method && new URL(request.url).pathname === path
  );
  return call ? call[0].clone().json() : Promise.resolve(null);
}

beforeEach(() => {
  window.sessionStorage.clear();
  // A completed sale marks this browser for the install hint; start each test clean.
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  // A browser install prompt left waiting by one test must not reach the next.
  takeInstallPrompt();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("selling", () => {
  it("records a three-item cash sale once and shows the server's receipt", async () => {
    const created = receipt();
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => json(201, created),
    });
    openTill();

    await tap(MILK_1L);
    await tap(MILK_1L);
    await tap(BREAD_TEXT);
    // Two taps on one product are one line of two, and its unit is read once.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: CHARGE })).toHaveTextContent(
        "XCD 29.00"
      )
    );
    expect(
      screen.getByRole("button", { name: "Open the basket, 3 items" })
    ).toBeVisible();
    expect(
      countCalls(spy, `GET /api/v1/commerce/org/products/${MILK_ID}/units`)
    ).toBe(1);

    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: "XCD 50.00" }));
    expect(screen.getByRole("status")).toHaveTextContent("Change XCD 21.00");
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));

    expect(await screen.findByText("Sale recorded.")).toBeInTheDocument();
    expect(screen.getByText("Receipt 7")).toBeInTheDocument();
    expect(screen.getByText("XCD 29.00")).toBeInTheDocument();
    expect(screen.getByText("XCD 21.00")).toBeInTheDocument();

    expect(countCalls(spy, SALES)).toBe(1);
    const request = spy.mock.calls.find(
      ([r]) => r.method === "POST" && new URL(r.url).pathname.endsWith("/sales")
    )?.[0];
    const body = await bodyOf(spy, SALES);
    // The client id makes a retry safe: the header is the same id as the body's.
    expect(request?.headers.get("Idempotency-Key")).toBe(body.id);
    expect(request?.headers.get("X-Barrels-Organisation")).toBe(SHOP.id);
    expect(body.tendered_minor).toBe(5000);
    expect(body.lines).toEqual([
      {
        product_unit_id: MILK_UNIT,
        quantity: 2,
        unit_price_minor: 1250,
        vat_rate_bp: 0,
      },
      {
        product_unit_id: BREAD_UNIT,
        quantity: 1,
        unit_price_minor: 400,
        vat_rate_bp: 0,
      },
    ]);

    // A new sale starts with an empty basket.
    fireEvent.click(screen.getByRole("button", { name: "New sale" }));
    expect(
      await screen.findByRole("button", { name: EMPTY_BASKET })
    ).toBeVisible();
  });

  it("sends a double tap on Complete sale once", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: async () => {
        await gate;
        return json(201, receipt());
      },
    });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    const complete = screen.getByRole("button", { name: "Complete sale" });
    // All three taps land before React re-renders, so only the ref guard stops them.
    act(() => {
      complete.click();
      complete.click();
      complete.click();
    });
    release?.();

    await screen.findByText("Sale recorded.");
    expect(countCalls(spy, SALES)).toBe(1);
  });

  it("keeps Complete sale off while the cash is short and says by how much", async () => {
    routeFetch({ ...catalogueRoutes(), [SALES]: () => json(201, receipt()) });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    const complete = await screen.findByRole("button", {
      name: "Complete sale",
    });
    expect(complete).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Cash given (XCD)"), {
      target: { value: "10" },
    });
    expect(screen.getByRole("status")).toHaveTextContent("Short by XCD 2.50.");
    expect(complete).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Cash given (XCD)"), {
      target: { value: "12.50" },
    });
    expect(screen.getByRole("status")).toHaveTextContent("Change XCD 0.00");
    expect(complete).toBeEnabled();
  });

  it("adds a custom amount and sends it as a described line", async () => {
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => json(201, receipt()),
    });
    openTill();
    await screen.findByText("Favourites");

    await tap(OTHER_AMOUNT);
    fireEvent.change(screen.getByLabelText("What is it? (optional)"), {
      target: { value: "Phone repair" },
    });
    fireEvent.change(screen.getByLabelText("Price (XCD)"), {
      target: { value: "35.5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add to basket" }));
    finishSlide();
    expect(
      await screen.findByRole("button", { name: CHARGE })
    ).toHaveTextContent("XCD 35.50");
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale recorded.");

    const body = await bodyOf(spy, SALES);
    expect(body.lines).toEqual([
      {
        description: "Phone repair",
        quantity: 1,
        unit_price_minor: 3550,
        vat_rate_bp: 0,
      },
    ]);
  });

  it("refuses a custom amount that is not an amount", async () => {
    routeFetch({ ...catalogueRoutes() });
    openTill();
    await screen.findByText("Favourites");
    await tap(OTHER_AMOUNT);
    fireEvent.change(screen.getByLabelText("Price (XCD)"), {
      target: { value: "twelve" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add to basket" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Type an amount");
    await tap("Close");
    finishSlide();
    expect(
      await screen.findByRole("button", { name: EMPTY_BASKET })
    ).toBeVisible();
  });

  it("sends the VAT rate for a registered business", async () => {
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SETTINGS]: () =>
        json(200, {
          vat_registered: true,
          standard_rate_bp: 1500,
          vat_registration_number: "T-1",
        }),
      [SALES]: () => json(201, receipt()),
    });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale recorded.");
    expect((await bodyOf(spy, SALES)).lines[0].vat_rate_bp).toBe(1500);
  });

  it("changes quantity and clears the basket", async () => {
    routeFetch({ ...catalogueRoutes() });
    openTill();
    await tap(MILK_1L);
    await tap(ONE_ITEM);
    await tap(ONE_MORE_MILK);
    const basket = screen.getByRole("dialog", { name: "Basket" });
    expect(
      within(basket).getByText("XCD 25.00", { selector: "p span" })
    ).toBeVisible();
    await tap("One fewer Milk 1L (each)");
    await tap("Remove Milk 1L (each)");
    expect(screen.getByText(NOTHING_IN_THE_BASKET_YET)).toBeVisible();
    expect(screen.getByRole("button", { name: "Charge" })).toBeDisabled();
  });

  it("shows a server refusal in words and keeps the basket", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: () =>
        json(400, { detail: "The cash given is less than the total" }),
    });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The service refused this."
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to basket" }));
    expect(
      await screen.findByRole("button", { name: CHARGE_MILK })
    ).toBeVisible();
  });

  it("shares the receipt through the system share sheet when there is one", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, share });
    routeFetch({ ...catalogueRoutes(), [SALES]: () => json(201, receipt()) });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Share receipt" })
    );

    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0]?.[0].text).toContain("Total XCD 29.00");
  });

  it.each([
    ["says so when the phone refuses to share", "NotAllowedError", true],
    [
      "stays quiet when the cashier closes the share sheet",
      "AbortError",
      false,
    ],
  ])("%s", async (_case, name, shown) => {
    const share = vi.fn().mockRejectedValue(new DOMException("no", name));
    vi.stubGlobal("navigator", { ...navigator, share });
    routeFetch({ ...catalogueRoutes(), [SALES]: () => json(201, receipt()) });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Share receipt" })
    );

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    await act(async () => {
      await share.mock.results[0]?.value.catch(() => undefined);
    });
    await waitFor(() =>
      expect(screen.queryAllByText(NOT_SHARED)).toHaveLength(shown ? 1 : 0)
    );
  });

  it("offers no share button where the phone has no share sheet", async () => {
    vi.stubGlobal("navigator", { ...navigator, share: undefined });
    routeFetch({ ...catalogueRoutes(), [SALES]: () => json(201, receipt()) });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale recorded.");
    expect(
      screen.queryByRole("button", { name: "Share receipt" })
    ).not.toBeInTheDocument();
  });
});

describe("the install hint", () => {
  const INSTALL_REGION = { name: "Install Shop Keeper" };

  /** Chrome offers its install prompt. Returns the prompt, to count its calls. */
  function browserOffersInstall() {
    const prompt = vi.fn(async () => undefined);
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), { prompt })
      );
    });
    return prompt;
  }

  /** One carton of milk, paid with the exact cash, up to its receipt. */
  async function sellMilk() {
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale recorded.");
  }

  it("is nowhere while selling, before any sale is complete", async () => {
    routeFetch({ ...catalogueRoutes(), [SALES]: () => json(201, receipt()) });
    browserOffersInstall();
    openTill();

    await tap(MILK_1L);
    expect(screen.queryByRole("region", INSTALL_REGION)).toBeNull();
    await tap(CHARGE);
    await screen.findByRole("button", { name: "Complete sale" });
    expect(screen.queryByRole("region", INSTALL_REGION)).toBeNull();
    // Looking for the hint writes nothing: only the basket is kept.
    expect(Object.keys(window.localStorage)).toHaveLength(1);
    expect(Object.keys(window.localStorage)[0]).toContain(".basket");
  });

  it("shows under the first receipt, where Complete sale no longer is", async () => {
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => json(201, receipt()),
    });
    const prompt = browserOffersInstall();
    openTill();
    await sellMilk();

    const hint = await screen.findByRole("region", INSTALL_REGION);
    expect(hint).toHaveTextContent(
      "Add Shop Keeper to your home screen to open it in one tap."
    );
    expect(screen.queryByRole("button", { name: "Complete sale" })).toBeNull();
    const buttons = screen
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(buttons.indexOf("Install")).toBeGreaterThan(
      buttons.indexOf("New sale")
    );
    // The one thing kept outside this tab: the hint's own small record.
    expect(Object.keys(window.localStorage)).toEqual([
      installStateKey(INSTALL_APP_ID),
    ]);

    fireEvent.click(within(hint).getByRole("button", { name: "Install" }));
    expect(prompt).toHaveBeenCalledTimes(1);
    // The hint is beside the sale, not part of it: one sale was sent.
    expect(countCalls(spy, SALES)).toBe(1);
  });

  it("stays away under the next receipt after Not now", async () => {
    routeFetch({ ...catalogueRoutes(), [SALES]: () => json(201, receipt()) });
    browserOffersInstall();
    openTill();
    await sellMilk();

    const hint = await screen.findByRole("region", INSTALL_REGION);
    const notNow = within(hint).getByRole("button", { name: "Not now" });
    notNow.focus();
    fireEvent.click(notNow);
    expect(screen.queryByRole("region", INSTALL_REGION)).toBeNull();
    // The focus is handed to the control before the hint, not dropped.
    expect(screen.getByRole("button", { name: "New sale" })).toHaveFocus();
    // The receipt and its way on are untouched.
    expect(screen.getByText("Receipt 7")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New sale" }));
    await sellMilk();
    expect(screen.queryByRole("region", INSTALL_REGION)).toBeNull();
  });
});

describe("finding products", () => {
  it("shows the products when there are no favourites, and still lets you search", async () => {
    routeFetch({ ...catalogueRoutes([]) });
    openTill();
    expect(await screen.findByRole("button", { name: ANY_MILK })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Search products"), {
      target: { value: "brea" },
    });
    expect(screen.getByRole("button", { name: BREAD_TEXT })).toBeVisible();
    expect(screen.queryByRole("button", { name: ANY_MILK })).toBeNull();
  });

  it("says so when a search finds nothing", async () => {
    routeFetch({ ...catalogueRoutes() });
    openTill();
    await screen.findByText("Favourites");
    fireEvent.change(screen.getByLabelText("Search products"), {
      target: { value: "zzz" },
    });
    expect(screen.getByText(NO_PRODUCT_MATCHES_THAT)).toBeVisible();
  });

  it("will not add a product with no price", async () => {
    routeFetch({ ...catalogueRoutes() });
    openTill();
    await screen.findByText("Favourites");
    fireEvent.change(screen.getByLabelText("Search products"), {
      target: { value: "mystery" },
    });
    await tap(MYSTERY_TIN);
    expect(screen.getByText(HAS_NO_PRICE_YET)).toBeVisible();
    expect(screen.getByRole("button", { name: "Charge" })).toBeDisabled();
  });

  it("shows no signal on opening, with a way to try again", async () => {
    let up = false;
    routeFetch({
      ...catalogueRoutes(),
      [FAVOURITES]: () => {
        if (!up) {
          throw new TypeError("Failed to fetch");
        }
        return json(200, page([MILK]));
      },
    });
    openTill();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No answer from Barrels"
    );
    up = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: MILK_1L })).toBeVisible();
  });

  it("shows a loading state while the products come", () => {
    routeFetch({
      ...catalogueRoutes(),
      [FAVOURITES]: () => new Promise<Response>(() => undefined),
    });
    openTill();
    expect(screen.getByRole("status")).toHaveTextContent("Loading products");
  });

  it("reads the unit's failure as a problem, not a silent miss", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [`GET /api/v1/commerce/org/products/${MILK_ID}/units`]: () =>
        json(404, { detail: "no" }),
    });
    openTill();
    await tap(MILK_1L);
    expect(await screen.findByRole("alert")).toHaveTextContent("not available");
    expect(screen.getByRole("button", { name: "Charge" })).toBeDisabled();
  });
});

describe("today", () => {
  it("lists the day's sales and the total from the API", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([receipt()], 2900)),
    });
    openTill();
    await tap("Today");

    expect(await screen.findByText("Takings today")).toBeVisible();
    expect(screen.getByText("XCD 29.00", { selector: "p" })).toBeVisible();
    expect(screen.getByText("1 sale")).toBeVisible();
    expect(screen.getByText("Receipt 7")).toBeVisible();
  });

  it("shows an empty day in words", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([], 0)),
    });
    openTill();
    await tap("Today");
    expect(await screen.findByText("No sales yet today.")).toBeVisible();
    expect(screen.getByText("XCD 0.00")).toBeVisible();
  });

  it("shows a failed load with a way to try again", async () => {
    let up = false;
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () =>
        up ? json(200, dayBody([], 0)) : json(500, { detail: "boom" }),
    });
    openTill();
    await tap("Today");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Something went wrong"
    );
    up = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No sales yet today.")).toBeVisible();
  });

  it("opens a receipt and voids it after a confirmation, with one id", async () => {
    let day = dayBody([receipt()], 2900);
    const voidReceipt = receipt({
      id: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
      receipt_number: 8,
      kind: "void",
      voids_sale_id: receipt().id,
      total_minor: -2900,
    });
    const spy = routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, day),
      [`POST /api/v1/commerce/org/sales/${receipt().id}/voids`]: () => {
        day = dayBody(
          [voidReceipt, receipt({ voided_by_sale_id: voidReceipt.id })],
          0,
          1
        );
        return json(201, voidReceipt);
      },
    });
    openTill();
    await tap("Today");
    fireEvent.click(await screen.findByRole("button", { name: RECEIPT_7 }));

    expect(screen.getByText("2 x Milk 1L (each)")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Void this sale" }));
    // Nothing is sent until the confirmation is accepted.
    expect(
      countCalls(spy, `POST /api/v1/commerce/org/sales/${receipt().id}/voids`)
    ).toBe(0);
    const group = screen.getByRole("group", { name: "Confirm void" });
    fireEvent.click(within(group).getByRole("button", { name: YES_VOID }));

    expect(await screen.findByText("Takings today")).toBeVisible();
    expect(screen.getByText(ONE_VOIDED)).toBeVisible();
    expect(screen.getByText("Receipt 7 (voided)")).toBeVisible();
    const voidCall = spy.mock.calls.find(([r]) =>
      r.url.endsWith("/voids")
    )?.[0];
    const body = await voidCall?.clone().json();
    expect(voidCall?.headers.get("Idempotency-Key")).toBe(body.id);
  });

  it("can back out of a void", async () => {
    const spy = routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([receipt()], 2900)),
    });
    openTill();
    await tap("Today");
    fireEvent.click(await screen.findByRole("button", { name: RECEIPT_7 }));
    fireEvent.click(screen.getByRole("button", { name: "Void this sale" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep the sale" }));
    expect(
      screen.getByRole("button", { name: "Void this sale" })
    ).toBeVisible();
    expect(spy.mock.calls.some(([r]) => r.url.endsWith("/voids"))).toBe(false);
  });

  it("offers no void on a sale that is already voided or on a void", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () =>
        json(
          200,
          dayBody(
            [
              receipt({
                voided_by_sale_id: "cccccccc-dddd-4eee-8fff-000000000000",
              }),
            ],
            0
          )
        ),
    });
    openTill();
    await tap("Today");
    fireEvent.click(await screen.findByRole("button", { name: RECEIPT_7 }));
    expect(screen.getByText("This sale was voided.")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Void this sale" })
    ).not.toBeInTheDocument();
  });

  it("keeps the basket when you look at Today and come back", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([], 0)),
    });
    openTill();
    await tap(MILK_1L);
    await tap("Today");
    await screen.findByText("No sales yet today.");
    await tap("Sell");
    expect(
      await screen.findByRole("button", { name: CHARGE_MILK })
    ).toBeVisible();
  });
});

describe("limits and notices", () => {
  it("blocks the 101st different line with a message", async () => {
    routeFetch({ ...catalogueRoutes() });
    openTill();
    await screen.findByText("Favourites");
    for (let index = 1; index <= 101; index += 1) {
      await tap(OTHER_AMOUNT);
      fireEvent.change(screen.getByLabelText("Price (XCD)"), {
        target: { value: String(index) },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add to basket" }));
      finishSlide();
    }
    expect(screen.getByText(AT_MOST_100)).toBeVisible();
    expect(
      await screen.findByRole("button", { name: "Open the basket, 100 items" })
    ).toBeVisible();
  });

  it("lets the cashier pick a unit, smallest first, and sells that unit", async () => {
    const SIX = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
    const spy = routeFetch({
      ...catalogueRoutes(),
      [`GET /api/v1/commerce/org/products/${MILK_ID}/units`]: () =>
        json(
          200,
          page([
            {
              id: MILK_UNIT,
              product_id: MILK_ID,
              name: "each",
              units_per_unit: 1,
              barcode: null,
              created_at: "2026-12-01T00:00:00Z",
            },
            {
              id: SIX,
              product_id: MILK_ID,
              name: "six-pack",
              units_per_unit: 6,
              barcode: null,
              created_at: "2026-12-01T00:00:00Z",
            },
          ])
        ),
      [SALES]: () => json(201, receipt()),
    });
    openTill();
    await tap(MILK_1L);
    // The picker shows each unit with its price; the smallest is preselected.
    const group = await screen.findByRole("group", {
      name: "Sell Milk 1L as",
    });
    expect(within(group).getByRole("radio", { name: EACH_UNIT })).toBeChecked();
    expect(within(group).getByText("XCD 75.00")).toBeVisible();
    fireEvent.click(within(group).getByRole("radio", { name: SIX_PACK }));
    fireEvent.click(
      within(group).getByRole("button", { name: "Add selected unit" })
    );
    // A second tap on the same product reuses the cached units and asks again.
    await tap(MILK_TILE);
    fireEvent.click(
      await screen.findByRole("button", { name: "Add selected unit" })
    );
    expect(
      countCalls(spy, `GET /api/v1/commerce/org/products/${MILK_ID}/units`)
    ).toBe(1);
    // Lines for different units of one product stay separate.
    await tap("Open the basket, 2 items");
    expect(screen.getByText("Milk 1L (six-pack)")).toBeVisible();
    expect(screen.getByText("Milk 1L (each)")).toBeVisible();
    await tap("Close");
    finishSlide();
    expect(
      await screen.findByRole("button", { name: CHARGE })
    ).toHaveTextContent("XCD 87.50");

    fireEvent.click(screen.getByRole("button", { name: CHARGE }));
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale recorded.");
    expect((await bodyOf(spy, SALES)).lines).toEqual([
      {
        product_unit_id: SIX,
        quantity: 1,
        unit_price_minor: 7500,
        vat_rate_bp: 0,
      },
      {
        product_unit_id: MILK_UNIT,
        quantity: 1,
        unit_price_minor: 1250,
        vat_rate_bp: 0,
      },
    ]);
  });

  it("uses the refreshed price when units arrive after reconnecting", async () => {
    let milk = product(MILK_ID, "Milk 1L", 500);
    const units = Promise.withResolvers<Response>();
    const spy = routeFetch({
      ...catalogueRoutes(),
      [FAVOURITES]: () => json(200, page([milk])),
      [PRODUCTS]: () => json(200, page([milk])),
      [`GET /api/v1/commerce/org/products/${MILK_ID}/units`]: () =>
        units.promise,
      [SALES]: () => json(201, receipt({ total_minor: 600 })),
    });
    openTill();
    await tap(MILK_1L);
    milk = product(MILK_ID, "Milk 1L", 600);
    window.dispatchEvent(new Event("online"));
    await screen.findByRole("button", { name: MILK_AT_SIX });
    units.resolve(json(200, unitPage(MILK_ID, MILK_UNIT)));

    await tap(ONE_ITEM);
    const basket = within(
      await screen.findByRole("dialog", { name: "Basket" })
    );
    expect(basket.getByRole("listitem")).toHaveTextContent("XCD 6.00");
    fireEvent.click(basket.getByRole("button", { name: "Charge" }));
    await tap(EXACT);
    await tap("Complete sale");
    await screen.findByText("Sale recorded.");
    expect((await bodyOf(spy, SALES)).lines).toEqual([
      {
        product_unit_id: MILK_UNIT,
        quantity: 1,
        unit_price_minor: 600,
        vat_rate_bp: 0,
      },
    ]);
  });

  it("says plainly when a product has no unit", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [`GET /api/v1/commerce/org/products/${MILK_ID}/units`]: () =>
        json(200, page([])),
    });
    openTill();
    await tap(MILK_1L);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "no unit set up"
    );
  });

  it("says when search results are cut off at 20", async () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      product(
        `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        `Tin ${index}`,
        100
      )
    );
    routeFetch({
      ...catalogueRoutes(),
      [PRODUCTS]: () => json(200, page(many)),
    });
    openTill();
    await screen.findByText("Favourites");
    fireEvent.change(screen.getByLabelText("Search products"), {
      target: { value: "tin" },
    });
    expect(screen.getByText(SHOWING_20)).toBeVisible();
  });

  it("says when the catalogue is larger than what search can see", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [PRODUCTS]: () => json(200, { ...page([MILK]), count: 5000 }),
    });
    openTill();
    await screen.findByText("Favourites");
    fireEvent.change(screen.getByLabelText("Search products"), {
      target: { value: "milk" },
    });
    expect(screen.getByText(SEARCHABLE)).toBeVisible();
  });

  it("hints at the format when the cash is not an amount", async () => {
    routeFetch({ ...catalogueRoutes() });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.change(await screen.findByLabelText("Cash given (XCD)"), {
      target: { value: "twelve" },
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Type an amount like 12.50."
    );
  });

  it("shows each sale once when Show more overlaps", async () => {
    const first = receipt();
    const second = receipt({
      id: "dddddddd-eeee-4fff-8000-111111111111",
      receipt_number: 8,
    });
    const third = receipt({
      id: "eeeeeeee-ffff-4000-8111-222222222222",
      receipt_number: 9,
    });
    let calls = 0;
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => {
        calls += 1;
        return json(200, {
          ...dayBody(calls === 1 ? [first, second] : [second, third], 100),
          count: 3,
        });
      },
    });
    openTill();
    await tap("Today");
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    await screen.findByText("Receipt 9");
    expect(screen.getAllByText("Receipt 8")).toHaveLength(1);
  });
});

describe("the unit picker", () => {
  const BREAD_SIX = "12121212-3434-4565-8787-989898989898";

  function twoUnits(productId: string, eachId: string, otherId: string) {
    return json(
      200,
      page(
        [
          [eachId, "each", 1],
          [otherId, "box", 6],
        ].map(([id, name, per]) => ({
          id,
          product_id: productId,
          name,
          units_per_unit: per,
          barcode: null,
          created_at: "2026-12-01T00:00:00Z",
        }))
      )
    );
  }

  it("starts each product on its smallest unit, takes focus, and gives it back", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [`GET /api/v1/commerce/org/products/${MILK_ID}/units`]: () =>
        twoUnits(MILK_ID, MILK_UNIT, "99999999-aaaa-4bbb-8ccc-dddddddddddd"),
      [`GET /api/v1/commerce/org/products/${BREAD_ID}/units`]: () =>
        twoUnits(BREAD_ID, BREAD_UNIT, BREAD_SIX),
    });
    openTill();
    await tap(MILK_TILE);
    const milkPicker = await screen.findByRole("group", {
      name: "Sell Milk 1L as",
    });
    await waitFor(() => expect(milkPicker).toHaveFocus());
    // Pick the larger unit, then tap another product without adding.
    fireEvent.click(within(milkPicker).getByRole("radio", { name: BOX_UNIT }));
    await tap(BREAD_TILE);
    const breadPicker = await screen.findByRole("group", {
      name: "Sell Bread as",
    });
    expect(
      within(breadPicker).getByRole("radio", { name: EACH_UNIT })
    ).toBeChecked();

    fireEvent.click(
      within(breadPicker).getByRole("button", { name: "Cancel" })
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: BREAD_TILE })).toHaveFocus()
    );
  });
});

const CHECKING_VOID = /Checking whether this void went through/u;
const NO_VOID_RECORD = /no record of this void/u;
const REFRESH = "POST /api/v1/auth/sessions/refresh";
const GET_SALE = "GET /api/v1/commerce/org/sales/*";
const NO_RECORD = /We can't find this sale on the server/u;
const NOTHING_CHARGED = /nothing was charged/u;
const STILL_CHECKING = /Still checking the last sale/u;
const CLOSED_APP = /If you close the app before this is settled/u;
const CHARGE_BREAD = /Charge XCD 4.00/u;
const TOKEN_WORDS = /token|bearer/iu;
const CHECKING = /Checking whether this sale was recorded/u;
const TOO_MANY = /Too many tries/u;
const NO_PRODUCTS_YET = /Products have not loaded yet/u;
const START_NEW = "I have checked: start a new sale";

function lost(): never {
  throw new TypeError("Failed to fetch");
}

async function pay() {
  await tap(MILK_1L);
  await tap(CHARGE);
  fireEvent.click(await screen.findByRole("button", { name: EXACT }));
  fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
}

/** How many times the app asked the server whether a sale exists. */
function checkCount(spy: ReturnType<typeof routeFetch>): number {
  return spy.mock.calls.filter(
    ([r]) =>
      r.method === "GET" &&
      new URL(r.url).pathname.startsWith("/api/v1/commerce/org/sales/")
  ).length;
}

async function saleIds(spy: ReturnType<typeof routeFetch>) {
  return await Promise.all(
    spy.mock.calls
      .filter(([r]) => r.method === "POST" && r.url.endsWith("/sales"))
      .map(([r]) =>
        r
          .clone()
          .json()
          .then((body) => body.id)
      )
  );
}

describe("the server decides after a send may have left", () => {
  it("stays locked when the check is refused with 429, then unlocks on a later answer", async () => {
    let check = 0;
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => {
        check += 1;
        return check === 1
          ? json(429, { detail: "slow" }, { "Retry-After": "7" })
          : json(404, { detail: "none" });
      },
    });
    openTill();
    await pay();

    expect(await screen.findByText(TOO_MANY)).toBeVisible();
    // The lock says where to look if the app is closed before it is settled.
    expect(screen.getByText(CLOSED_APP)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Complete sale" })).toBeNull();
    expect(screen.queryByLabelText("Cash given (XCD)")).toBeNull();
    expect(
      screen.getByRole("button", { name: SWITCH_BUSINESS })
    ).toBeDisabled();
    expect(window.localStorage.getItem(ATTEMPT_KEY)).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText(NO_RECORD)).toBeVisible();
    // A 404 says the sale was not found, nothing more.
    expect(screen.queryByText(NOTHING_CHARGED)).toBeNull();
    expect(screen.queryByText(CLOSED_APP)).toBeNull();
  });

  it("shows the receipt when the check finds the sale", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => json(200, receipt()),
    });
    openTill();
    await pay();
    expect(await screen.findByText("Sale recorded.")).toBeVisible();
    expect(screen.getByText("Receipt 7")).toBeVisible();
    // The sale was never changed, so the receipt carries no note.
    expect(screen.queryByText(RECEIPT_MAY_DIFFER)).toBeNull();
    expect(window.localStorage.getItem(ATTEMPT_KEY)).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: SWITCH_BUSINESS })
      ).toBeEnabled()
    );
  });

  it("unlocks only when the check says 404, and then retries with the same id and body", async () => {
    let posts = 0;
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => {
        posts += 1;
        return posts === 1 ? lost() : json(201, receipt());
      },
      [GET_SALE]: () => json(404, { detail: "none" }),
    });
    openTill();
    await pay();
    expect(await screen.findByText(NO_RECORD)).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: SWITCH_BUSINESS })
      ).toBeEnabled()
    );
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale recorded.");

    const sent = await saleIds(spy);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
  });

  it("lets the cashier change an unrecorded sale; the id stays", async () => {
    let posts = 0;
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => {
        posts += 1;
        return posts === 1 ? lost() : json(201, receipt());
      },
      [GET_SALE]: () => json(404, { detail: "none" }),
    });
    openTill();
    await pay();
    await screen.findByText(NO_RECORD);
    fireEvent.change(screen.getByLabelText("Cash given (XCD)"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale recorded.");
    const bodies = await Promise.all(
      spy.mock.calls
        .filter(([r]) => r.method === "POST" && r.url.endsWith("/sales"))
        .map(([r]) => r.clone().json())
    );
    expect(bodies[1].id).toBe(bodies[0].id);
    expect(bodies[1].tendered_minor).toBe(2000);
    // The server answered the changed send itself, so the receipt is that sale.
    expect(screen.queryByText(RECEIPT_MAY_DIFFER)).toBeNull();
  });

  it("shows the original receipt, with a note, when a changed retry is refused 409 and the check finds the sale", async () => {
    let checks = 0;
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => {
        // The first send is lost on the way back; the changed one meets the id in use.
        return countCalls(spy, SALES) === 1
          ? lost()
          : json(409, { detail: "id_reused" });
      },
      [GET_SALE]: () => {
        checks += 1;
        return checks === 1
          ? json(404, { detail: "none" })
          : json(200, receipt());
      },
    });
    openTill();
    await pay();
    await screen.findByText(NO_RECORD);

    fireEvent.change(screen.getByLabelText("Cash given (XCD)"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));

    expect(await screen.findByText("Sale recorded.")).toBeVisible();
    expect(screen.getByText("Receipt 7")).toBeVisible();
    expect(screen.getByText(RECEIPT_MAY_DIFFER)).toBeVisible();
    expect(screen.getByText(RECEIPT_MAY_DIFFER)).toHaveAttribute(
      "role",
      "status"
    );
    // The receipt is the server's: the cash of the first send, not the change.
    expect(screen.getByText("XCD 50.00")).toBeVisible();
    expect(checkCount(spy)).toBe(2);
    const bodies = await Promise.all(
      spy.mock.calls
        .filter(([r]) => r.method === "POST" && r.url.endsWith("/sales"))
        .map(([r]) => r.clone().json())
    );
    expect(bodies).toHaveLength(2);
    expect(bodies[1].id).toBe(bodies[0].id);
    expect(bodies[1].tendered_minor).toBe(2000);
    expect(window.localStorage.getItem(ATTEMPT_KEY)).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: SWITCH_BUSINESS })
      ).toBeEnabled()
    );

    // The note belongs to that receipt only.
    fireEvent.click(screen.getByRole("button", { name: "New sale" }));
    expect(
      await screen.findByRole("button", { name: EMPTY_BASKET })
    ).toBeVisible();
    expect(screen.queryByText(RECEIPT_MAY_DIFFER)).toBeNull();
  });

  it("keeps the note across a reload between the changed send and the check", async () => {
    let found = false;
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => {
        if (found) {
          return json(200, receipt());
        }
        return json(404, { detail: "none" });
      },
    });
    const first = openTill();
    await pay();
    await screen.findByText(NO_RECORD);
    fireEvent.change(screen.getByLabelText("Cash given (XCD)"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText(CHECKING);
    await waitFor(() =>
      expect(
        JSON.parse(window.localStorage.getItem(ATTEMPT_KEY) ?? "{}").body
          ?.tendered_minor
      ).toBe(2000)
    );
    await screen.findByText(NO_RECORD);
    first.unmount();

    found = true;
    openTill();
    expect(await screen.findByText("Sale recorded.")).toBeVisible();
    expect(screen.getByText(RECEIPT_MAY_DIFFER)).toBeVisible();
  });

  it("says why Complete sale does nothing when a stored sale opens before the products load", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => json(404, { detail: "none" }),
    });
    const first = openTill();
    await pay();
    await screen.findByText(NO_RECORD);
    first.unmount();

    routeFetch({
      ...catalogueRoutes(),
      [PRODUCTS]: () => json(500, { detail: "down" }),
      [GET_SALE]: () => json(404, { detail: "none" }),
    });
    openTill();
    await screen.findByText(NO_RECORD);
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    expect(await screen.findByText(NO_PRODUCTS_YET)).toBeVisible();
  });

  it("stays locked after a reload when the check is refused with 401, then finds the sale", async () => {
    let mode: "refuse" | "found" = "refuse";
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () =>
        mode === "refuse" ? json(401, { detail: "no" }) : json(200, receipt()),
      [REFRESH]: () => json(401, { detail: "no" }),
    });
    const first = openTill();
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    first.unmount();

    const second = openTill();
    expect(
      await screen.findByRole("button", { name: "Check again" })
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Complete sale" })).toBeNull();
    expect(window.localStorage.getItem(ATTEMPT_KEY)).not.toBeNull();
    second.unmount();

    // Signed in again: the stored sale is checked and found.
    mode = "found";
    openTill();
    expect(await screen.findByText("Sale recorded.")).toBeVisible();
  });

  it("checks a stored sale on opening, after a reload", async () => {
    let known = false;
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () =>
        known ? json(200, receipt()) : json(404, { detail: "none" }),
    });
    const first = openTill();
    await pay();
    await screen.findByText(NO_RECORD);
    first.unmount();
    known = true;
    openTill();
    expect(await screen.findByText("Sale recorded.")).toBeVisible();
    expect(checkCount(spy)).toBeGreaterThanOrEqual(2);
  });

  it("reaches a confirmed way out when the catalogue is down and a sale is pending", async () => {
    const first = (() => {
      routeFetch({
        ...catalogueRoutes(),
        [SALES]: lost,
        [GET_SALE]: () => json(503, { detail: "down" }),
      });
      return openTill();
    })();
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    first.unmount();
    cleanup();

    routeFetch({
      ...catalogueRoutes(),
      [FAVOURITES]: () => json(500, { detail: "down" }),
      [GET_SALE]: () => json(503, { detail: "down" }),
    });
    openTill();
    const out = await screen.findByRole("button", { name: START_NEW });
    fireEvent.click(out);
    // A confirmation comes first; nothing is forgotten yet.
    expect(window.localStorage.getItem(ATTEMPT_KEY)).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Yes, start a new sale" })
    );
    expect(window.localStorage.getItem(ATTEMPT_KEY)).toBeNull();
    expect(await screen.findByRole("alert")).toBeVisible();
  });

  it("opens locked after a tab switch while the request is in flight", async () => {
    let lose: (() => void) | undefined;
    const spy = routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([], 0)),
      [SALES]: () =>
        new Promise<Response>((_resolve, reject) => {
          lose = () => reject(new TypeError("Failed to fetch"));
        }),
      [GET_SALE]: () => json(200, receipt()),
    });
    openTill();
    await pay();
    await tap("Today");
    await screen.findByText("No sales yet today.");
    await tap("Sell");
    expect(await screen.findByText(CHECKING)).toBeVisible();
    expect(screen.queryByLabelText("Cash given (XCD)")).toBeNull();

    await act(async () => {
      lose?.();
      await Promise.resolve();
    });
    expect(await screen.findByText("Sale recorded.")).toBeVisible();
    expect(countCalls(spy, SALES)).toBe(1);
  });

  it("opens the receipt when the answer lands while on Today", async () => {
    let answer: ((response: Response) => void) | undefined;
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([], 0)),
      [SALES]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    openTill();
    await pay();
    await tap("Today");
    await screen.findByText("No sales yet today.");
    await act(async () => {
      answer?.(json(201, receipt()));
      await Promise.resolve();
    });
    expect(await screen.findByText("Sale recorded.")).toBeVisible();
  });

  it("blocks Switch business and tells the app a sale is pending", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => json(503, { detail: "down" }),
    });
    const onPending = vi.fn();
    const { onSwitch } = openTill(onPending);
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    const button = screen.getByRole("button", { name: SWITCH_BUSINESS });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onSwitch).not.toHaveBeenCalled();
    expect(onPending).toHaveBeenLastCalledWith(true);
  });

  it("asks the server again when the phone comes back online", async () => {
    let up = false;
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => (up ? json(200, receipt()) : lost()),
    });
    openTill();
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    up = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText("Sale recorded.")).toBeVisible();
  });

  it("treats a 409 and an unreadable 2xx as checks to make, not refusals", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => json(409, { detail: "id_reused" }),
      [GET_SALE]: () => json(200, receipt()),
    });
    openTill();
    await pay();
    expect(await screen.findByText("Sale recorded.")).toBeVisible();
    cleanup();

    routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => json(201, { not: "a receipt" }),
      [GET_SALE]: () => json(200, { still: "not a receipt" }),
    });
    openTill();
    await pay();
    expect(
      await screen.findByText("This sale was recorded. Check Today.")
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: START_NEW }));
    fireEvent.click(
      screen.getByRole("button", { name: "Yes, start a new sale" })
    );
    expect(
      await screen.findByRole("button", { name: EMPTY_BASKET })
    ).toBeVisible();
  });

  it("keeps the lock in memory when storage refuses a write", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => json(503, { detail: "down" }),
    });
    openTill();
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    expect(screen.queryByRole("button", { name: "Complete sale" })).toBeNull();
    expect(
      screen.getByRole("button", { name: SWITCH_BUSINESS })
    ).toBeDisabled();
  });

  it.each([400, 422])(
    "unlocks a first send refused with %i without asking the server",
    async (status) => {
      const spy = routeFetch({
        ...catalogueRoutes(),
        [SALES]: () => json(status, { detail: "bad" }),
        [GET_SALE]: () => json(500, { detail: "must not be called" }),
      });
      openTill();
      await pay();
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "The service refused this."
      );
      expect(checkCount(spy)).toBe(0);
      expect(
        screen.getByRole("button", { name: "Complete sale" })
      ).toBeEnabled();
      expect(window.localStorage.getItem(ATTEMPT_KEY)).toBeNull();
    }
  );

  it.each([401, 403, 429])(
    "keeps a first send refused with %i locked until the server answers",
    async (status) => {
      const spy = routeFetch({
        ...catalogueRoutes(),
        [SALES]: () => json(status, { detail: "no" }),
        [GET_SALE]: () => json(status, { detail: "no" }),
        [REFRESH]: () => json(401, { detail: "no" }),
      });
      openTill();
      await pay();
      expect(
        await screen.findByRole("button", { name: "Check again" })
      ).toBeVisible();
      if (status !== 401) {
        // A refused sign-in ends the session before the check can leave the phone.
        expect(checkCount(spy)).toBeGreaterThanOrEqual(1);
      }
      expect(
        screen.queryByRole("button", { name: "Complete sale" })
      ).toBeNull();
    }
  );

  it("unlocks a first send refused with 404 once the check also says 404", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => json(404, { detail: "unit" }),
      [GET_SALE]: () => json(404, { detail: "none" }),
    });
    openTill();
    await pay();
    expect(await screen.findByText(NO_RECORD)).toBeVisible();
  });

  it("survives an app restart: restored from localStorage, nothing in sessionStorage, no token", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => json(503, { detail: "down" }),
    });
    const first = openTill();
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    const stored = window.localStorage.getItem(ATTEMPT_KEY) ?? "";
    expect(stored).not.toBe("");
    expect(stored).not.toMatch(TOKEN_WORDS);
    first.unmount();
    // A closed app: the tab's sessionStorage is gone, localStorage stays.
    window.sessionStorage.clear();
    openTill();
    expect(await screen.findByText(CHECKING)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Complete sale" })).toBeNull();
  });

  it("drops a stored sale older than 24 hours and keeps one just under", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => json(503, { detail: "down" }),
    });
    const first = openTill();
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    const stored = JSON.parse(window.localStorage.getItem(ATTEMPT_KEY) ?? "{}");
    first.unmount();

    const hour = 3_600_000;
    window.localStorage.setItem(
      ATTEMPT_KEY,
      JSON.stringify({ ...stored, savedAt: Date.now() - 23 * hour })
    );
    const young = openTill();
    expect(await screen.findByText(CHECKING)).toBeVisible();
    young.unmount();

    window.localStorage.setItem(
      ATTEMPT_KEY,
      JSON.stringify({ ...stored, savedAt: Date.now() - 25 * hour })
    );
    openTill();
    expect(await screen.findByText("Favourites")).toBeVisible();
    expect(window.localStorage.getItem(ATTEMPT_KEY)).toBeNull();
  });

  it("drops a stored sale with no save time", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => json(503, { detail: "down" }),
    });
    const first = openTill();
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    const { savedAt: _omit, ...legacy } = JSON.parse(
      window.localStorage.getItem(ATTEMPT_KEY) ?? "{}"
    );
    first.unmount();
    window.localStorage.setItem(ATTEMPT_KEY, JSON.stringify(legacy));
    openTill();
    expect(await screen.findByText("Favourites")).toBeVisible();
    expect(window.localStorage.getItem(ATTEMPT_KEY)).toBeNull();
  });

  it("is not restored for another person and is dropped when it is not valid", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () => json(503, { detail: "down" }),
    });
    const first = openTill();
    await pay();
    await screen.findByRole("button", { name: "Check again" });
    const stored = window.localStorage.getItem(ATTEMPT_KEY) ?? "";
    first.unmount();

    window.localStorage.clear();
    window.localStorage.setItem(
      `shopkeeper.sale.00000000-0000-4000-8000-000000000000.${SHOP.id}`,
      stored
    );
    const second = openTill();
    expect(await screen.findByText("Favourites")).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: SWITCH_BUSINESS })
      ).toBeEnabled()
    );
    second.unmount();

    const broken = JSON.parse(stored);
    broken.body.lines[0].quantity = 0;
    window.localStorage.setItem(ATTEMPT_KEY, JSON.stringify(broken));
    openTill();
    expect(await screen.findByText("Favourites")).toBeVisible();
    expect(window.localStorage.getItem(ATTEMPT_KEY)).toBeNull();
  });
});

describe("a void that may have left", () => {
  const SALE_ID = receipt().id;
  const VOID_PATH = `POST /api/v1/commerce/org/sales/${SALE_ID}/voids`;

  async function startVoid() {
    await tap("Today");
    fireEvent.click(await screen.findByRole("button", { name: RECEIPT_7 }));
    fireEvent.click(screen.getByRole("button", { name: "Void this sale" }));
    fireEvent.click(screen.getByRole("button", { name: YES_VOID }));
  }

  it("treats a sale the check finds voided as done", async () => {
    let voided = false;
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([receipt()], voided ? 0 : 2900)),
      [VOID_PATH]: lost,
      [`GET /api/v1/commerce/org/sales/${SALE_ID}`]: () => {
        voided = true;
        return json(
          200,
          receipt({ voided_by_sale_id: "cccccccc-dddd-4eee-8fff-000000000000" })
        );
      },
    });
    openTill();
    await startVoid();
    expect(await screen.findByText("Takings today")).toBeVisible();
    expect(window.localStorage.length).toBe(0);
  });

  it("stays locked while the check fails, then allows a retry with the same id once the sale is found unvoided", async () => {
    let check = 0;
    const spy = routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([receipt()], 2900)),
      [VOID_PATH]: lost,
      [`GET /api/v1/commerce/org/sales/${SALE_ID}`]: () => {
        check += 1;
        return check === 1
          ? json(503, { detail: "down" })
          : json(200, receipt());
      },
    });
    openTill();
    await startVoid();
    expect(
      await screen.findByRole("button", { name: "Check again" })
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Void this sale" })).toBeNull();
    await tap("Check again");
    expect(await screen.findByText(NO_VOID_RECORD)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Void this sale" }));
    fireEvent.click(screen.getByRole("button", { name: YES_VOID }));
    await screen.findByText(CHECKING_VOID);
    const ids = await Promise.all(
      spy.mock.calls
        .filter(([r]) => r.url.endsWith("/voids"))
        .map(([r]) =>
          r
            .clone()
            .json()
            .then((body) => body.id)
        )
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it.each([
    [403, "Your role does not allow this. Ask the business owner."],
    [
      409,
      "The server refused this void: the sale may already be voided. Check the receipt.",
    ],
  ])(
    "gives the reason for a void refused with %i once the check has answered",
    async (status, reason) => {
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const spy = routeFetch({
        ...catalogueRoutes(),
        [DAY]: () => json(200, dayBody([receipt()], 2900)),
        [VOID_PATH]: () => json(status, { detail: "no" }),
        [`GET /api/v1/commerce/org/sales/${SALE_ID}`]: async () => {
          await gate;
          return json(200, receipt());
        },
      });
      openTill();
      await startVoid();
      // The status alone settles nothing: no reason is shown until the check answers.
      expect(await screen.findByText(CHECKING_VOID)).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Void this sale" })
      ).toBeNull();

      release?.();
      expect(await screen.findByText(NO_VOID_RECORD)).toBeVisible();
      expect(screen.getByRole("alert")).toHaveTextContent(reason);
      expect(countCalls(spy, `GET /api/v1/commerce/org/sales/${SALE_ID}`)).toBe(
        1
      );
      expect(window.localStorage.length).toBe(1);
    }
  );

  it("gives no reason when the void was lost, not refused", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([receipt()], 2900)),
      [VOID_PATH]: lost,
      [`GET /api/v1/commerce/org/sales/${SALE_ID}`]: () => json(200, receipt()),
    });
    openTill();
    await startVoid();
    expect(await screen.findByText(NO_VOID_RECORD)).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a void in flight across an app restart (localStorage, no token)", async () => {
    const spy = routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([receipt()], 2900)),
      [VOID_PATH]: lost,
      [`GET /api/v1/commerce/org/sales/${SALE_ID}`]: () =>
        json(503, { detail: "down" }),
    });
    const first = openTill();
    await startVoid();
    await screen.findByRole("button", { name: "Check again" });
    const keys = Object.keys(window.localStorage).filter((key) =>
      key.startsWith("shopkeeper.void.")
    );
    expect(keys).toHaveLength(1);
    expect(window.localStorage.getItem(keys[0] ?? "")).not.toMatch(TOKEN_WORDS);
    first.unmount();
    // A closed app: the tab's sessionStorage is gone, localStorage stays.
    window.sessionStorage.clear();
    openTill();
    await tap("Today");
    fireEvent.click(await screen.findByRole("button", { name: RECEIPT_7 }));
    expect(await screen.findByText(CHECKING_VOID)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Void this sale" })).toBeNull();
    expect(countCalls(spy, VOID_PATH)).toBe(1);
  });

  it("keeps the reason through a failed check, and drops it when the void is found", async () => {
    let check = 0;
    let voided = false;
    routeFetch({
      ...catalogueRoutes(),
      [DAY]: () => json(200, dayBody([receipt()], 2900)),
      [VOID_PATH]: () => json(403, { detail: "no" }),
      [`GET /api/v1/commerce/org/sales/${SALE_ID}`]: () => {
        check += 1;
        if (check === 1) {
          return json(503, { detail: "down" });
        }
        return json(
          200,
          receipt(
            voided
              ? { voided_by_sale_id: "cccccccc-dddd-4eee-8fff-000000000000" }
              : {}
          )
        );
      },
    });
    openTill();
    await startVoid();
    // The failed check speaks for itself; the refusal waits for an answer.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Something went wrong"
    );
    await tap("Check again");
    expect(await screen.findByText(NO_VOID_RECORD)).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your role does not allow this."
    );

    // A retry that the check then finds voided is done: back on Today, no reason left.
    voided = true;
    fireEvent.click(screen.getByRole("button", { name: "Void this sale" }));
    fireEvent.click(screen.getByRole("button", { name: YES_VOID }));
    expect(await screen.findByText("Takings today")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a new sale while an old check is still on its way", () => {
  it("keeps Complete sale off, and says why, until the check has answered", async () => {
    let answer: ((response: Response) => void) | undefined;
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    openTill();
    await pay();
    await screen.findByText(CHECKING);
    fireEvent.click(screen.getByRole("button", { name: START_NEW }));
    fireEvent.click(
      screen.getByRole("button", { name: "Yes, start a new sale" })
    );

    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    const complete = screen.getByRole("button", { name: "Complete sale" });
    expect(complete).toBeDisabled();
    // The cashier is told why, and a tap sends nothing.
    expect(screen.getByText(STILL_CHECKING)).toBeVisible();
    fireEvent.click(complete);
    expect(countCalls(spy, SALES)).toBe(1);

    await act(async () => {
      answer?.(json(404, { detail: "none" }));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Complete sale" })
      ).toBeEnabled()
    );
    expect(screen.queryByText(STILL_CHECKING)).toBeNull();
    // The 404 was about the earlier sale: this one is not marked as missing.
    expect(screen.queryByText(NO_RECORD)).toBeNull();
  });

  it("leaves the new basket alone when the earlier sale's answer arrives late", async () => {
    let answer: ((response: Response) => void) | undefined;
    const spy = routeFetch({
      ...catalogueRoutes(),
      [SALES]: lost,
      [GET_SALE]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    openTill();
    await pay();
    await screen.findByText(CHECKING);
    fireEvent.click(screen.getByRole("button", { name: START_NEW }));
    fireEvent.click(
      screen.getByRole("button", { name: "Yes, start a new sale" })
    );

    // A different basket for the next customer.
    await tap(BREAD_TILE);
    await tap(CHARGE_BREAD);
    expect(await screen.findByText(STILL_CHECKING)).toBeVisible();

    // The earlier sale turns out to be recorded: that must not finish this one.
    await act(async () => {
      answer?.(json(200, receipt()));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByText(STILL_CHECKING)).toBeNull());
    expect(screen.queryByText("Sale recorded.")).toBeNull();
    expect(screen.getByRole("heading", { name: "Take cash" })).toBeVisible();
    expect(window.localStorage.getItem(ATTEMPT_KEY)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to basket" }));
    expect(
      await screen.findByRole("button", { name: CHARGE_BREAD })
    ).toBeVisible();
    await tap(ONE_ITEM);
    expect(screen.getByText("Bread (each)")).toBeVisible();
    expect(countCalls(spy, SALES)).toBe(1);
  });
});

describe("a basket that was not charged", () => {
  const priced = (minor: number) => ({
    ...catalogueRoutes([product(MILK_ID, "Milk 1L", minor), BREAD]),
    [PRODUCTS]: () =>
      json(200, page([product(MILK_ID, "Milk 1L", minor), BREAD])),
  });
  const draftKeys = () =>
    Object.keys(window.localStorage).filter((key) => key.includes(".draft."));

  it("is there again after a restart, and is gone once it is charged", async () => {
    routeFetch({ ...catalogueRoutes(), [SALES]: () => json(201, receipt()) });
    const { unmount } = openTill();
    await tap(MILK_1L);
    await screen.findByRole("button", { name: ONE_ITEM });
    unmount();
    openTill();
    await screen.findByText(BASKET_KEPT);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale recorded.");
    expect(draftKeys()).toEqual([]);
  });

  it("never charges an old price: the line goes and is named", async () => {
    routeFetch(priced(1250));
    const { unmount } = openTill();
    await tap(MILK_1L);
    await tap(BREAD_TILE);
    await screen.findByRole("button", { name: "Open the basket, 2 items" });
    unmount();
    routeFetch(priced(1300));
    openTill();
    expect(await screen.findByText(BASKET_KEPT)).toHaveTextContent(
      "changed: Milk 1L. Add it again."
    );
    await tap(ONE_ITEM);
    expect(screen.queryByRole("button", { name: ONE_MORE_MILK })).toBeNull();
    screen.getByRole("button", { name: "One more Bread (each)" });
  });

  it("is checked again when the internet comes back during a sale", async () => {
    routeFetch(priced(1250));
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    await screen.findByRole("button", { name: "Complete sale" });
    routeFetch(priced(1300));
    window.dispatchEvent(new Event("online"));
    await screen.findByText(BASKET_KEPT);
    expect(screen.queryByRole("button", { name: "Complete sale" })).toBeNull();
  });
});

describe("the phone's Back in the till", () => {
  const steps = (count: number) =>
    waitFor(() => expect(window.history.state?.pwaStep ?? 0).toBe(count));

  it("goes from the cash step to the basket, and from Today to Sell", async () => {
    routeFetch({ ...catalogueRoutes(), [DAY]: () => json(200, page([])) });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    await steps(1);
    window.history.back();
    await screen.findByRole("button", { name: ONE_ITEM });
    await tap("Today");
    await steps(1);
    window.history.back();
    await screen.findByRole("button", { name: ONE_ITEM });
    await steps(0);
  });

  it("does not leave a sale that may exist", async () => {
    routeFetch({
      ...catalogueRoutes(),
      [SALES]: () => new Promise<Response>(() => undefined),
    });
    openTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    fireEvent.click(await screen.findByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await steps(1);
    const push = vi.spyOn(window.history, "pushState");
    window.history.back();
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    await steps(1);
    expect(screen.queryByRole("button", { name: ONE_MORE_MILK })).toBeNull();
  });
});

describe("turning a tablet", () => {
  function openRotatingTill(overrides = {}) {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => media);
    routeFetch({ ...catalogueRoutes(), ...overrides });
    openTill();
    return () =>
      act(() => {
        media.matches = !media.matches;
        media.dispatchEvent(new Event("change"));
      });
  }

  it("keeps typed cash", async () => {
    const rotate = openRotatingTill();
    await tap(MILK_1L);
    await tap(CHARGE);
    const cash = await screen.findByLabelText("Cash given (XCD)");
    fireEvent.change(cash, { target: { value: "16.75" } });
    rotate();
    expect(screen.getByLabelText("Cash given (XCD)")).toHaveValue("16.75");
  });

  it("keeps the other amount and the selected unit", async () => {
    const [each] = unitPage(MILK_ID, MILK_UNIT).data;
    const rotate = openRotatingTill({
      [`GET /api/v1/commerce/org/products/${MILK_ID}/units`]: () =>
        json(
          200,
          page([
            each,
            { ...each, id: BREAD_UNIT, name: "six-pack", units_per_unit: 6 },
          ])
        ),
    });
    await tap(OTHER_AMOUNT);
    const price = await screen.findByLabelText("Price (XCD)");
    fireEvent.change(price, { target: { value: "3.25" } });
    rotate();
    expect.soft(screen.queryByLabelText("Price (XCD)")).toHaveValue("3.25");
    const close = screen.queryByRole("button", { name: "Close" });
    if (close) {
      fireEvent.click(close);
      finishSlide();
    }
    await tap(MILK_1L);
    const unit = await screen.findByRole("radio", { name: SIX_PACK });
    fireEvent.click(unit);
    rotate();
    expect(screen.getByRole("radio", { name: SIX_PACK })).toBeChecked();
  });
});

describe("with room for two columns", () => {
  /** A tablet: the page reports that two columns fit. */
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      addEventListener: vi.fn(),
      matches: true,
      media,
      removeEventListener: vi.fn(),
    }));
  });

  it("keeps the products, with the basket and then the cash step beside them", async () => {
    routeFetch({ ...catalogueRoutes(), [SALES]: () => json(201, receipt()) });
    openTill();
    const side = await screen.findByRole("complementary", {
      name: "This sale",
    });
    expect(within(side).getByText(NOTHING_IN_THE_BASKET_YET)).toBeVisible();
    await tap(MILK_1L);
    expect(await within(side).findByText("Milk 1L (each)")).toBeVisible();
    // The basket is on the page, so there is no button that opens it.
    expect(screen.queryByRole("button", { name: ONE_ITEM })).toBeNull();

    await tap(CHARGE);
    expect(
      within(side).getByRole("heading", { name: "Take cash" })
    ).toBeVisible();
    // Under the cash step nothing may change the basket.
    expect(screen.getByText("Bread").closest("[inert]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: EXACT }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    expect(await within(side).findByText("Receipt 7")).toBeVisible();

    // The next customer's first product starts the next sale.
    await tap(BREAD_TILE);
    expect(await within(side).findByText("Bread (each)")).toBeVisible();
    expect(screen.queryByText("Receipt 7")).toBeNull();
  });
});
