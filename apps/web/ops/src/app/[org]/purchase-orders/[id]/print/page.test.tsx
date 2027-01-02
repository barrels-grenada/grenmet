import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { OpsApiError } from "@/lib/api";
import type { PurchaseReader } from "@/lib/purchase/data";
import PurchasePrintPage from "./page";

const api = {
  order: vi.fn().mockResolvedValue({ status: "approved", can_print: true }),
  print: vi.fn().mockResolvedValue({
    asset_id: "fictional-asset",
    supplier: "Fictional Supplier",
    budget_reference: "FICTIONAL",
    budget_year: 2100,
    currency: "XCD",
    total_minor: 9575,
    number: 1,
    issue_year: 2100,
    approved_at: "2027-01-02T09:00:00Z",
    lines: [],
  }),
  asset: vi.fn(),
};

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn().mockResolvedValue({ accessToken: "fictional" }),
}));
vi.mock("@/lib/purchase/data", () => ({
  loadPurchase: async (
    _token: string,
    _org: string,
    read: (reader: PurchaseReader) => Promise<unknown>
  ) => {
    try {
      return {
        kind: "ok",
        organisationName: "Fictional Workshop",
        data: await read(api as unknown as PurchaseReader),
      };
    } catch {
      return { kind: "failed" };
    }
  },
}));

const show = async () =>
  render(
    await PurchasePrintPage({
      params: Promise.resolve({ org: "fictional", id: "order" }),
    } as Parameters<typeof PurchasePrintPage>[0])
  );

it("prints the asset's name", async () => {
  api.asset.mockResolvedValueOnce({ name: "Paper Comet Pump", code: "PCP" });
  await show();
  expect(screen.getByText("Paper Comet Pump")).toBeVisible();
});

it.each([403, 404])(
  "prints the order without an asset line after %s",
  async (status) => {
    api.asset.mockRejectedValueOnce(new OpsApiError(status));
    await show();
    expect(screen.getByText("Fictional Supplier")).toBeVisible();
    expect(screen.queryByText("Asset")).toBeNull();
  }
);

it("does not print an order whose asset could not be read", async () => {
  api.asset.mockRejectedValueOnce(new OpsApiError(500));
  await show();
  expect(screen.getByRole("alert")).toHaveTextContent("Try again");
  expect(screen.queryByText("Fictional Supplier")).toBeNull();
});
