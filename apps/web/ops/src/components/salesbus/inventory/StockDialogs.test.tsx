import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { AddItemDialog, AddLocationDialog, StockDialog } from "./StockDialogs";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const BASE = "http://localhost";
const UNSURE =
  "We don't know if this was saved. Press again here, or check the stock before you enter it anew.";
const MOVEMENTS = `${BASE}/api/v1/stores/stock-movements`;
const access = http.get(`${BASE}/api/v1/stores/access`, () =>
  HttpResponse.json({ can_manage: true })
);
const server = setupServer(access);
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
afterEach(() => {
  server.resetHandlers();
  router.refresh.mockClear();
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
    http.post(MOVEMENTS, ({ request }) => {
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
  expect(await screen.findByRole("alert")).toHaveTextContent(UNSURE);

  book("5");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your first attempt may already be booked. Close this form and check the stock before trying again."
  );

  dialog.unmount();
  openStockDialog();
  book("5");
  expect(await screen.findByRole("alert")).toHaveTextContent(UNSURE);

  expect(keys).toHaveLength(3);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).toBeTruthy();
  expect(keys[2]).not.toBe(keys[0]);
});

it("reads the stock again after a lost answer, and once more on closing", async () => {
  server.use(http.post(MOVEMENTS, () => HttpResponse.error()));
  openStockDialog();
  book("4");
  expect(await screen.findByRole("alert")).toHaveTextContent(UNSURE);
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(2));
});

it("does not reload the page while there is no network", async () => {
  const asked = vi.fn();
  server.use(
    http.post(MOVEMENTS, () => HttpResponse.error()),
    http.get(`${BASE}/api/v1/stores/access`, () => {
      asked();
      return HttpResponse.error();
    })
  );
  openStockDialog();
  book("4");
  expect(await screen.findByRole("alert")).toHaveTextContent(UNSURE);
  await waitFor(() => expect(asked).toHaveBeenCalled());
  expect(router.refresh).not.toHaveBeenCalled();
});

it("reads the stock again when the amount was changed after a lost answer", async () => {
  server.use(
    http.post(MOVEMENTS, () =>
      HttpResponse.json(
        {
          detail:
            "This Idempotency-Key was already used with a different request",
        },
        { status: 409 }
      )
    )
  );
  openStockDialog();
  book("5");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your first attempt may already be booked."
  );
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
});

it("shows the server's reason for a refusal and reads nothing again", async () => {
  server.use(
    http.post(MOVEMENTS, () =>
      HttpResponse.json({ detail: "Not enough stock" }, { status: 422 })
    )
  );
  openStockDialog();
  book("4");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Not enough stock"
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(router.refresh).not.toHaveBeenCalled();
});

it("says when a pasted reason does not fit", () => {
  openStockDialog();
  const reason = screen.getByLabelText("Reason (optional)");
  const paste = (text: string) =>
    fireEvent.paste(reason, { clipboardData: { getData: () => text } });
  paste("a".repeat(500));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  paste("a".repeat(501));
  expect(screen.getByRole("status")).toHaveTextContent(
    "Only the first 500 characters fit"
  );
  fireEvent.input(reason, { target: { value: "a".repeat(499) } });
  expect(screen.getByRole("status")).toBeInTheDocument();
  fireEvent.input(reason, { target: { value: "Delivery note 4411" } });
  expect(screen.queryByRole("status")).not.toBeInTheDocument();

  paste("a".repeat(501));
  expect(screen.getByRole("status")).toBeInTheDocument();
  fireEvent.input(reason, {
    inputType: "historyUndo",
    target: { value: "a".repeat(300) },
  });
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it.each([
  ["Name", 200],
  ["SKU", 60],
  ["Unit", 30],
  ["Category", 100],
])("says when a pasted %s of an item does not fit", (label, limit) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddItemDialog categories={[]} defaultCategory="" onClose={vi.fn()} />
    </QueryClientProvider>
  );
  fireEvent.paste(screen.getByLabelText(label), {
    clipboardData: { getData: () => "a".repeat(limit + 1) },
  });
  expect(screen.getByRole("status")).toHaveTextContent(
    `Only the first ${limit} characters fit`
  );
});

it.each([
  ["Name", 150],
  ["Code", 40],
])("says when a pasted %s of a location does not fit", (label, limit) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddLocationDialog onClose={vi.fn()} />
    </QueryClientProvider>
  );
  fireEvent.paste(screen.getByLabelText(label), {
    clipboardData: { getData: () => "a".repeat(limit + 1) },
  });
  expect(screen.getByRole("status")).toHaveTextContent(
    `Only the first ${limit} characters fit`
  );
});
