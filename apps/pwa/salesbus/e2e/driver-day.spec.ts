import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

const HARBOUR = /Harbour Distributors/u;
const CORNER = /^Corner Shop/u;
const HILL = /^Hill Shop/u;
const API = "http://localhost:3099";
const ORG = "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d";
const MILK = "9f1e2d3c-4b5a-4698-8a7b-6c5d4e3f2a1b";
const RUN = "3d5f7a9b-2e4c-4b6d-8f1a-0c2e4a6b8d1f";
const ROUTE = "4e6a8b1c-3f5d-4c7e-9a2b-1d3f5a7c9e2a";
const USER = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const STOPS = ["Corner Shop", "Bay Mart", "Hill Shop"].map((label, index) => ({
  id: `5f7a9b2c-4a6e-4d8f-8b3c-2e4a6b8d0f1${index}`,
  position: index + 1,
  label,
  contact_id: null,
}));
const CORS = {
  "access-control-allow-origin": "http://localhost:3030",
  "access-control-allow-headers":
    "Authorization, Content-Type, X-Barrels-Organisation",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};

function login() {
  const now = new Date();
  const later = new Date(now.getTime() + 12 * 3_600_000).toISOString();
  const stamp = now.toISOString();
  return {
    access_token: "access-token-one",
    token_type: "bearer",
    access_token_expires_at: new Date(now.getTime() + 900_000).toISOString(),
    session_expires_at: later,
    session: {
      id: "5a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      user_id: USER,
      client_type: "web",
      app_name: "salesbus",
      mfa_verified_at: null,
      expires_at: later,
      last_used_at: stamp,
      created_at: stamp,
      updated_at: stamp,
      revoked_at: null,
    },
    user: {
      id: USER,
      email: "driver@example.test",
      full_name: "Test Driver",
      is_active: true,
      is_superuser: false,
    },
    session_token: "s".repeat(43),
  };
}

/** The API the app talks to: only what a driver's day needs. */
async function mockApi(page: Page) {
  const visits: Record<string, unknown>[] = [];
  let started = false;
  await page.route(`${API}/**`, (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const reply = (status: number, body: unknown) =>
      route.fulfill({
        status,
        headers: CORS,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: CORS });
    }
    const key = `${request.method()} ${pathname}`;
    const base = "/api/v1/commerce/org/salesbus";
    switch (key) {
      case "POST /api/v1/auth/apps/salesbus/handoff/redeem":
        return reply(200, login());
      case "GET /api/v1/commerce/me/organisations":
        return reply(200, [
          { id: ORG, name: "Harbour Distributors", role: "owner" },
        ]);
      case "GET /api/v1/commerce/org/products":
        return reply(200, {
          data: [
            {
              id: MILK,
              name: "Milk 1L",
              base_unit: "each",
              zero_rated: false,
              favourite_position: null,
              current_price: {
                id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
                product_id: MILK,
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
          size: 100,
        });
      case `GET ${base}/routes`:
        return reply(200, {
          data: [
            {
              id: ROUTE,
              name: "North run",
              stops: STOPS,
              created_at: "2026-12-01T00:00:00Z",
            },
          ],
          count: 1,
          page: 1,
          size: 100,
        });
      case `GET ${base}/runs`:
        return reply(200, {
          data: started ? [runBody(visits)] : [],
          count: started ? 1 : 0,
          page: 1,
          size: 100,
        });
      case `POST ${base}/runs`:
        started = true;
        return reply(201, runBody(visits));
      case `GET ${base}/runs/${RUN}/visits`:
        return reply(200, visits.map(visitBody));
      case `POST ${base}/runs/${RUN}/visits`: {
        const body = request.postDataJSON() as Record<string, unknown>;
        visits.push(body);
        return reply(201, visitBody(body));
      }
      case `GET ${base}/runs/${RUN}/summary`:
        return reply(200, summaryBody(visits));
      default:
        return reply(404, { detail: `no mock for ${key}` });
    }
  });
  return visits;
}

function runBody(visits: Record<string, unknown>[]) {
  return {
    id: RUN,
    route_id: ROUTE,
    route_name: "North run",
    run_date: "2026-12-05",
    driver_user_id: USER,
    started_at: "2026-12-05T13:00:00Z",
    stops: STOPS,
    visited_stop_ids: visits.map((visit) => visit.stop_id),
  };
}

function visitBody(body: Record<string, unknown>) {
  const lines =
    (body.lines as { quantity: number; unit_price_minor: number }[]) ?? [];
  return {
    ...body,
    run_id: RUN,
    lines: lines.map((line) => ({
      ...line,
      unit_id: null,
      units_per_unit: 1,
      line_total_minor: line.quantity * line.unit_price_minor,
    })),
    cash_collected_minor: body.cash_collected_minor ?? null,
    note: body.note ?? null,
    skip_reason: body.skip_reason ?? null,
    recorded_by: USER,
    created_at: "2026-12-05T14:00:00Z",
  };
}

/** The totals the real API computes: the sum of the recorded lines and cash. */
function summaryBody(visits: Record<string, unknown>[]) {
  const sold = visits.flatMap(
    (visit) =>
      (visit.lines as { quantity: number; unit_price_minor: number }[]) ?? []
  );
  const quantity = sold.reduce((sum, line) => sum + line.quantity, 0);
  const sales = sold.reduce(
    (sum, line) => sum + line.quantity * line.unit_price_minor,
    0
  );
  const cash = visits.reduce(
    (sum, visit) => sum + Number(visit.cash_collected_minor ?? 0),
    0
  );
  return {
    run_id: RUN,
    run_date: "2026-12-05",
    currency: "XCD",
    stops_total: 3,
    visited_count: visits.filter((v) => v.outcome === "visited").length,
    skipped_count: visits.filter((v) => v.outcome === "skipped").length,
    sales_total_minor: sales,
    cash_collected_minor: cash,
    products: [
      {
        product_id: MILK,
        product_name: "Milk 1L",
        base_quantity: quantity,
        amount_minor: sales,
      },
    ],
  };
}

/** How many screens of the app Back can close now (pwa-kit back-step.ts). */
const openSteps = (page: Page): Promise<number> =>
  page.evaluate(() => Number(window.history.state?.pwaStep ?? 0));

test("a driver completes three stops and sees the day's totals", {
  tag: ["@journey-driver-day", "@smoke"],
}, async ({ page }) => {
  const visits = await mockApi(page);
  // A stand-in for auth.barrels.gd: it sends the browser straight back with a
  // code and the state it was given (the real page signs the person in first).
  await page.route("http://localhost:3098/continue*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const back = new URL(query.get("redirect_uri") ?? "");
    back.searchParams.set("code", "e2e-one-use-code-0123456789");
    back.searchParams.set("state", query.get("state") ?? "");
    return route.fulfill({
      status: 302,
      headers: { Location: back.toString() },
    });
  });
  await page.goto("/");

  await page.getByRole("button", { name: "Sign in with Barrels" }).click();
  await expect(page).toHaveURL("http://localhost:3030/");
  await page.getByRole("button", { name: HARBOUR }).click();
  // Closing a screen must never reload the app (packages/pwa-kit back-step.ts).
  let loads = 0;
  page.on("domcontentloaded", () => {
    loads += 1;
  });

  await page.getByRole("button", { name: "Start today's run" }).click();

  await page.getByRole("button", { name: "Open Corner Shop" }).click();
  await expect(page.getByText("Stop 1 of 3", { exact: true })).toBeVisible();
  const save = page.getByRole("button", { name: "Save stop" });
  const footerBefore = await save.boundingBox();
  const note = page.getByLabel("Note, if needed");
  await note.scrollIntoViewIfNeeded();
  const noteBox = await note.boundingBox();
  const cashBox = await page.getByLabel("Cash taken (XCD)").boundingBox();
  expect(noteBox).not.toBeNull();
  expect(cashBox).not.toBeNull();
  expect((noteBox?.y ?? 0) + (noteBox?.height ?? 0)).toBeLessThan(
    cashBox?.y ?? 0
  );
  expect(await save.boundingBox()).toEqual(footerBefore);
  await page.getByRole("button", { name: "One more Milk 1L" }).click();
  await page.getByRole("button", { name: "One more Milk 1L" }).click();
  await page.getByLabel("Cash taken (XCD)").fill("25");
  await page.getByRole("button", { name: "Save stop" }).click();

  await page.getByRole("button", { name: CORNER }).click();
  await expect(page.getByText("2 × Milk 1L")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save stop" })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to stops" }).click();

  await page.getByRole("button", { name: "Open Bay Mart" }).click();
  await page.getByRole("button", { name: "One more Milk 1L" }).click();
  await page.getByLabel("Cash taken (XCD)").fill("5");
  await page.getByRole("button", { name: "Save stop" }).click();

  await page.getByRole("button", { name: "Open Hill Shop" }).click();
  await page.getByRole("button", { name: "Skip stop" }).click();
  await page.getByLabel("Why is this stop skipped?").fill("shut");
  await page.getByRole("button", { name: "Confirm skip" }).click();

  const skipped = page.getByRole("button", { name: HILL });
  await expect(skipped.getByText("Skipped")).toBeVisible();
  await skipped.click();
  await expect(page.getByText("Skipped: shut")).toBeVisible();
  await page.getByRole("button", { name: "Back to stops" }).click();

  await page.getByRole("button", { name: "See the day's totals" }).click();
  await expect(
    page
      .getByRole("definition")
      .and(page.getByText("XCD 37.50", { exact: true }))
  ).toBeVisible();
  await expect(page.getByText("XCD 30.00")).toBeVisible();
  await expect(page.getByText("Milk 1L × 3")).toBeVisible();
  // Two steps deep, then Back: it lands on an entry the app made itself. Then the
  // same page opens the sheet again; a reloaded one would have left the totals.
  const account = page.getByRole("button", { exact: true, name: "Account" });
  await account.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect.poll(() => openSteps(page)).toBe(2);
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await account.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect.poll(() => openSteps(page)).toBe(2);
  expect(loads).toBe(0);
  expect(visits).toHaveLength(3);
  expect(visits[0]).toMatchObject({
    outcome: "visited",
    cash_collected_minor: 2500,
    lines: [{ product_id: MILK, quantity: 2, unit_price_minor: 1250 }],
  });
  expect(visits[2]).toMatchObject({ outcome: "skipped", skip_reason: "shut" });
});
