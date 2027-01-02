import type { PurchaseDetail } from "@barrelsgd/api-client";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { OpsApiError } from "@/lib/api";
import type { PurchaseReader } from "@/lib/purchase/data";
import { nameOf } from "@/lib/purchase/words";
import { OrderDetail } from "./detail";
import { PurchaseList } from "./list";

const ids = {
  order: "10000000-0000-4000-8000-000000000010",
  req: "10000000-0000-4000-8000-000000000020",
  asset: "fictional-hidden-asset",
  signer: "10000000-0000-4000-8000-000000000030",
};
const org = "fictional";
const base = `/${org}/purchase-orders`;
const path = `${base}/${ids.order}`;
const order: PurchaseDetail = {
  id: ids.order,
  requisition_id: ids.req,
  asset_id: ids.asset,
  supplier: "Fictional Supplier",
  budget_reference: "FICTIONAL",
  budget_year: 2100,
  currency: "XCD",
  total_minor: 987_654_321,
  version: 1,
  round: 0,
  step: null,
  status: "draft",
  number: null,
  issue_year: null,
  department_id: "fictional",
  preparer_id: ids.signer,
  requester_id: ids.signer,
  created_at: "2027-01-02T00:00:00Z",
  lines: [],
  rounds: [],
  eligible: [],
  people: [{ id: ids.signer, name: "Fictional Signer" }],
  blocked: false,
  remedy: null,
  can_edit: false,
  can_submit: false,
  can_withdraw: false,
  can_approve: false,
  can_reject: false,
  can_return: false,
  can_print: false,
};

async function show<T>(
  page: Promise<ReactElement>,
  api: Partial<PurchaseReader>
) {
  const element = await page;
  const props = element.props as {
    read: (reader: Partial<PurchaseReader>) => Promise<T>;
    children: (data: T) => ReactNode;
  };
  return render(props.children(await props.read(api)));
}

afterEach(cleanup);

it("uses the detail people list for past signers and omits an unknown account ID", () => {
  expect(nameOf(order, ids.signer)).toBe("Fictional Signer");
  expect(nameOf(order, ids.req)).toBe("Name unknown");
});

it("retains URL filters on reads and form submission and lets people clear either", async () => {
  const list = vi.fn().mockResolvedValue({ data: [], count: 0 });
  const searchParams = Promise.resolve({
    asset_id: ids.asset,
    requisition_id: ids.req,
    budget_year: "2100",
  });
  const { container } = await show(
    PurchaseList({ params: Promise.resolve({ org }), searchParams }),
    { list }
  );
  expect(list).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      asset_id: ids.asset,
      requisition_id: ids.req,
      budget_year: 2100,
    })
  );
  expect(screen.queryByLabelText("Asset ID")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Requisition ID")).not.toBeInTheDocument();
  const form = new FormData(container.querySelector("form") as HTMLFormElement);
  expect(form.get("asset_id")).toBe(ids.asset);
  expect(form.get("requisition_id")).toBe(ids.req);
  const clear = (name: string) =>
    new URL(
      screen.getByRole("link", { name }).getAttribute("href") ?? "",
      "https://fixture.test"
    ).searchParams;
  expect(clear("Clear linked asset filter").get("asset_id")).toBeNull();
  expect(clear("Clear linked asset filter").get("requisition_id")).toBe(
    ids.req
  );
  expect(
    clear("Clear linked requisition filter").get("requisition_id")
  ).toBeNull();
  expect(clear("Clear linked requisition filter").get("budget_year")).toBe(
    "2100"
  );
});

function detail(
  asset: PurchaseReader["asset"],
  requisition: PurchaseReader["requisition"]
) {
  return show(
    OrderDetail({
      params: Promise.resolve({ org, id: ids.order }),
      searchParams: Promise.resolve({}),
    }),
    { order: vi.fn().mockResolvedValue(order), asset, requisition }
  );
}

it("uses readable asset and requisition labels and links", async () => {
  await detail(
    vi.fn().mockResolvedValue({ id: ids.asset, name: "Imaginary Moon Pump" }),
    vi.fn().mockResolvedValue({ reference: "FICT-REQ" })
  );
  expect(
    screen.getByRole("link", { name: "Imaginary Moon Pump" })
  ).toHaveAttribute("href", `/${org}/assets/${ids.asset}`);
  expect(screen.getByRole("link", { name: "FICT-REQ" })).toHaveAttribute(
    "href",
    `${path}/requisition`
  );
});

it.each([new OpsApiError(403), new Error("Fictional failed read")])(
  "keeps linked record IDs out of the page after %s",
  async (failure) => {
    const denied = vi.fn().mockRejectedValue(failure);
    const { container } = await detail(denied, denied);
    expect(screen.getByText("Fictional Supplier")).toBeVisible();
    expect(screen.getByText("Linked asset")).toBeVisible();
    expect(screen.getByText("Linked requisition")).toBeVisible();
    expect(container.innerHTML).not.toContain(ids.req);
    expect(container.innerHTML).not.toContain(ids.asset);
  }
);
