import type { ItemPublic } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { InventoryProductCard } from "./InventoryProductCard";
import { AddItemDialog, AddLocationDialog, StockDialog } from "./StockDialogs";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const item: ItemPublic = {
  id: "item",
  name: `Refillable pens with ${"blue".repeat(12)}`,
  sku: "PEN",
  category: "Stationery",
  is_active: true,
  on_hand: 12,
  unit: "box",
};
const locations = [
  { id: "main", name: "Main store", code: "MAIN", is_active: true },
];

it("lets an inventory tile grow to show the full name above the balance", () => {
  render(<InventoryProductCard item={item} />);
  const card = screen.getByRole("button");
  const name = screen.getByText(item.name);
  const balance = screen.getByText("12 box");
  expect(card).toContainElement(name);
  expect(card).toHaveClass("flex-col");
  expect(card).not.toHaveClass("aspect-square");
  expect(name).toHaveClass("wrap-anywhere");
  expect(name).not.toHaveClass("line-clamp-2");
  expect(name.nextElementSibling).toBe(balance);
});

function show(dialog: React.ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      {dialog}
    </QueryClientProvider>
  );
}

it.each([
  [
    "item",
    <AddItemDialog
      categories={[]}
      defaultCategory="Stationery"
      key="item"
      onClose={vi.fn()}
    />,
  ],
  ["location", <AddLocationDialog key="location" onClose={vi.fn()} />],
  [
    "movement",
    <StockDialog
      item={item}
      key="movement"
      locations={locations}
      onClose={vi.fn()}
    />,
  ],
])("enlarges %s controls including the close button for touch", (_, dialog) => {
  show(dialog);
  const popup = screen.getByRole("dialog");
  expect(popup).toContainElement(screen.getByRole("button", { name: "Close" }));
  expect(popup).toHaveClass(
    "pointer-coarse:[&_:is(button,input,select)]:min-h-11",
    "pointer-coarse:[&_button]:min-w-11"
  );
});

it("keeps the whole issue reason and blocks saving until it fits", () => {
  show(<StockDialog item={item} locations={locations} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Action"), {
    target: { value: "ISSUE" },
  });
  fireEvent.change(screen.getByLabelText("Quantity"), {
    target: { value: "1" },
  });
  const reason = screen.getByRole("textbox", { name: "Reason" });
  expect(reason).toBeRequired();
  expect(reason).not.toHaveAttribute("maxlength");
  expect(reason).toHaveAccessibleDescription("500 characters maximum.");
  const exact = `${"a".repeat(499)}🌱`;
  fireEvent.change(reason, { target: { value: `${exact} extra` } });
  expect(reason).toHaveValue(`${exact} extra`);
  expect(reason).toHaveAccessibleDescription(
    "Reason too long. Use 500 characters or fewer."
  );
  expect(reason).toHaveAttribute("aria-invalid", "true");
  const form = reason.closest("form");
  expect(form).toBeInvalid();
  fireEvent.change(reason, { target: { value: exact } });
  expect(form).toBeValid();
  expect(reason).toHaveAccessibleDescription("500 characters maximum.");
});
