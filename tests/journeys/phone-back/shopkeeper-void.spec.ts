import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

/**
 * Shop Keeper after a real return from sign-in: a cash sale, its void, and Back.
 * A step of the history that Next.js does not know makes it reload the page, and
 * the app then opens on Sell. So every test here also counts the page loads.
 */

const API = "http://localhost:3099";
const AUTH = "http://localhost:3098";
const APP = "http://localhost:3043";
const ORG = "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d";
const USER = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const CODE = "e2e-one-use-code-0123456789";
const CORS = {
  "access-control-allow-headers":
    "Authorization, Content-Type, Idempotency-Key, X-Barrels-Organisation",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-origin": APP,
};
const OTHER_AMOUNT = /^other amount\b/iu;
const CHARGE = /^charge\b/iu;
const EXACT = /^exact /iu;
const RECEIPT_ROW = /^receipt 1\b/iu;
const VOIDED_ROW = /^receipt 1 \(voided\)/iu;
const SIGNED_OUT = /\/signed-out/u;

function login() {
  const stamp = new Date().toISOString();
  const later = new Date(Date.now() + 12 * 3_600_000).toISOString();
  return {
    access_token: "access-token-one",
    access_token_expires_at: new Date(Date.now() + 900_000).toISOString(),
    session: {
      app_name: "shopkeeper",
      client_type: "web",
      created_at: stamp,
      expires_at: later,
      id: "5a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      last_used_at: stamp,
      mfa_verified_at: null,
      revoked_at: null,
      updated_at: stamp,
      user_id: USER,
    },
    session_expires_at: later,
    session_token: "s".repeat(43),
    token_type: "bearer",
    user: {
      email: "cashier@example.test",
      full_name: "Test Cashier",
      id: USER,
      is_active: true,
      is_superuser: false,
    },
  };
}

interface SaleRequest {
  id: string;
  lines: { description?: string; quantity: number; unit_price_minor: number }[];
  tendered_minor?: number;
}

const list = (data: unknown[]) => ({
  count: data.length,
  data,
  page: 1,
  size: 100,
});

/** A shop with an empty catalogue that keeps its sales while the test runs. */
async function mockShop(page: Page): Promise<void> {
  const sales: Record<string, unknown>[] = [];
  await page.route(`${API}/**`, (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const reply = (status: number, body: unknown) =>
      route.fulfill({
        body: JSON.stringify(body),
        contentType: "application/json",
        headers: CORS,
        status,
      });
    if (request.method() === "OPTIONS") {
      return route.fulfill({ headers: CORS, status: 204 });
    }
    const key = `${request.method()} ${pathname.replace("/api/v1/", "")}`;
    switch (key) {
      case "POST auth/apps/shopkeeper/handoff/redeem":
        return reply(200, login());
      case "GET commerce/me/organisations":
        return reply(200, [{ id: ORG, name: "Harbour Shop", role: "owner" }]);
      case "GET commerce/org/favourites":
      case "GET commerce/org/products":
        return reply(200, list([]));
      case "GET commerce/org/settings":
        return reply(200, {
          standard_rate_bp: 1500,
          vat_registered: false,
          vat_registration_number: null,
        });
      case "GET commerce/org/sales":
        return reply(200, {
          ...list(sales),
          date: "2026-12-05",
          sale_count: sales.length,
          total_minor: 0,
          vat_minor: 0,
          void_count: 0,
        });
      case "POST commerce/org/sales": {
        const sale = saleBody(request.postDataJSON() as SaleRequest);
        sales.push(sale);
        return reply(201, sale);
      }
      default:
        break;
    }
    const sale = sales.find((row) => pathname.includes(String(row.id)));
    if (sale && request.method() === "POST") {
      const { id } = request.postDataJSON() as { id: string };
      sale.voided_by_sale_id = id;
      return reply(201, {
        ...sale,
        id,
        kind: "void",
        receipt_number: 2,
        voided_by_sale_id: null,
        voids_sale_id: sale.id,
      });
    }
    return sale
      ? reply(200, sale)
      : reply(404, { detail: `no mock for ${key}` });
  });
}

function saleBody(body: SaleRequest): Record<string, unknown> {
  const total = body.lines.reduce(
    (sum, line) => sum + line.quantity * line.unit_price_minor,
    0
  );
  return {
    change_minor: 0,
    currency: "XCD",
    id: body.id,
    kind: "sale",
    lines: body.lines.map((line, index) => ({
      catalogue_price_minor: null,
      description: line.description ?? "Other amount",
      line_number: index + 1,
      line_total_minor: line.quantity * line.unit_price_minor,
      product_id: null,
      product_unit_id: null,
      quantity: line.quantity,
      unit_price_minor: line.unit_price_minor,
      vat_minor: 0,
      vat_rate_bp: 0,
    })),
    receipt_number: 1,
    recorded_by: USER,
    sold_at: "2026-12-05T15:30:00Z",
    tendered_minor: total,
    total_minor: total,
    vat_minor: 0,
    void_reason: null,
    voided_by_sale_id: null,
    voids_sale_id: null,
  };
}

/** Signs in as a person does: to the sign-in site and back with a code. */
async function signIn(page: Page): Promise<() => number> {
  await mockShop(page);
  await page.route(`${AUTH}/**`, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const target = query.get("redirect_uri");
    if (!target) {
      return route.fulfill({ body: "Signed out", contentType: "text/html" });
    }
    const back = new URL(target);
    back.searchParams.set("code", CODE);
    back.searchParams.set("state", query.get("state") ?? "");
    return route.fulfill({
      headers: { Location: back.toString() },
      status: 302,
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with Barrels" }).click();
  await page.getByRole("button", { name: "Harbour Shop" }).click();
  await expect(tab(page, "Sell")).toHaveAttribute("aria-current", "page");
  // The one-use code is gone from the address and from this history entry.
  await expect(page).toHaveURL(`${APP}/`);
  const state = await page.evaluate(() => JSON.stringify(history.state));
  expect(state).not.toContain(CODE);
  let loads = 0;
  page.on("domcontentloaded", () => {
    loads += 1;
  });
  return () => loads;
}

const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Shop Keeper" })
    .getByRole("button", { exact: true, name });

async function sellOneDollar(page: Page): Promise<void> {
  await page.getByRole("button", { name: OTHER_AMOUNT }).click();
  await page.getByLabel("Price (XCD)").fill("1.00");
  await page.getByRole("button", { name: "Add to basket" }).click();
  await page.getByRole("button", { name: CHARGE }).click();
  await page.getByRole("button", { name: EXACT }).click();
  await page.getByRole("button", { name: "Complete sale" }).click();
  await expect(page.getByText("Sale recorded.")).toBeVisible();
}

/** Waits until Back can close this many screens of the app (pwa-kit back-step.ts). */
const atStep = (page: Page, steps: number) =>
  expect
    .poll(() => page.evaluate(() => Number(window.history.state?.pwaStep ?? 0)))
    .toBe(steps);

const JOURNEY = { tag: ["@journey-shopkeeper-back"] };

test(
  "a void after sign-in stays on Today with the voided sale",
  JOURNEY,
  async ({ page }) => {
    const loads = await signIn(page);
    await sellOneDollar(page);
    await tab(page, "Today").click();
    await page.getByRole("button", { name: RECEIPT_ROW }).click();
    await page.getByRole("button", { name: "Void this sale" }).click();
    await page.getByRole("button", { name: "Yes, void the sale" }).click();
    await expect(page.getByRole("button", { name: VOIDED_ROW })).toBeVisible();
    await atStep(page, 1);
    // Still the same page: the voided sale opens. A reloaded one shows Sell.
    await page.getByRole("button", { name: VOIDED_ROW }).click();
    await atStep(page, 2);
    expect(loads()).toBe(0);
    await expect(tab(page, "Today")).toHaveAttribute("aria-current", "page");
  }
);

test(
  "Back closes one screen at a time after sign-in",
  JOURNEY,
  async ({ page }) => {
    const loads = await signIn(page);
    await sellOneDollar(page);
    await tab(page, "Today").click();
    await page.getByRole("button", { name: RECEIPT_ROW }).click();
    await expect(page.getByText("Back to today")).toBeVisible();
    await atStep(page, 2);
    await page.goBack();
    await expect(page.getByText("Back to today")).toHaveCount(0);
    await expect(tab(page, "Today")).toHaveAttribute("aria-current", "page");
    await atStep(page, 1);
    await page.goBack();
    await expect(tab(page, "Sell")).toHaveAttribute("aria-current", "page");
    await atStep(page, 0);
    expect(loads()).toBe(0);
    await expect(page).toHaveURL(`${APP}/`);
  }
);

test("sheets and sign-out work after sign-in", JOURNEY, async ({ page }) => {
  const loads = await signIn(page);
  // A sheet that is closed by Back, by its button, and by its own save.
  await page.getByRole("button", { name: OTHER_AMOUNT }).click();
  await expect(page.getByLabel("Price (XCD)")).toBeVisible();
  await atStep(page, 1);
  await page.goBack();
  await expect(page.getByLabel("Price (XCD)")).toHaveCount(0);
  await page.getByRole("button", { name: OTHER_AMOUNT }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByLabel("Price (XCD)")).toHaveCount(0);
  await tab(page, "Today").click();
  await page.getByRole("button", { exact: true, name: "Account" }).click();
  await atStep(page, 2);
  expect(loads()).toBe(0);
  await page.getByRole("button", { exact: true, name: "Sign out" }).click();
  await expect(page).toHaveURL(SIGNED_OUT);
});
