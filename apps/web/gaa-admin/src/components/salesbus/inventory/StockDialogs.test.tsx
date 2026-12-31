import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { StockDialog } from "./StockDialogs";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const BASE = "http://localhost";
const server = setupServer();
const ITEM = {
  id: "22222222-2222-4222-8222-222222222222",
  sku: "PEN-1",
  name: "Pens",
  category: "Stationery",
  unit: "box",
  is_active: true,
  on_hand: 20,
};
const LOCATIONS = [
  {
    id: "5b9d8f40-2f1c-4a76-9c3e-1e2f3a4b5c66",
    code: "MAIN",
    name: "Main store",
    is_active: true,
  },
];

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterAll(() => server.close());

function openStockDialog() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StockDialog item={ITEM} locations={LOCATIONS} onClose={vi.fn()} />
    </QueryClientProvider>
  );
}

function book(quantity: string) {
  fireEvent.change(screen.getByLabelText("Quantity"), {
    target: { value: quantity },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
}

it("keeps the stock key for an edited retry and renews it when reopened", async () => {
  const keys: (string | null)[] = [];
  server.use(
    http.post(`${BASE}/api/v1/stores/stock-movements`, ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      if (keys.length === 2) {
        return HttpResponse.json(
          {
            detail:
              "This Idempotency-Key was already used with a different request",
          },
          { status: 409 }
        );
      }
      return HttpResponse.json({ detail: "Try again" }, { status: 503 });
    })
  );
  const dialog = openStockDialog();
  book("4");
  expect(await screen.findByRole("alert")).toHaveTextContent("Try again");

  book("5");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your first attempt may already be booked. Close this form and check the stock before trying again."
  );

  dialog.unmount();
  openStockDialog();
  book("5");
  expect(await screen.findByRole("alert")).toHaveTextContent("Try again");

  expect(keys).toHaveLength(3);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).toBeTruthy();
  expect(keys[2]).not.toBe(keys[0]);
});
