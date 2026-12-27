import { SessionUserProvider } from "@barrelsgd/auth";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { GmsCatalogueProvider } from "@/components/cap/gms-catalogue";
import { renderWithGmsCatalogue } from "@/test/with-gms-catalogue";
import { ProductDesk } from "./product-desk";

const REASON = /Reason for choosing/u;
const NOT_RAISED = /another person is signed in now/u;
const NO_LONGER = /may no longer raise a warning/u;
const CONFLICT = "Somebody else saved this product. Load it again.";
const CONFLICT_SHOWN = new RegExp(`no warning was raised: ${CONFLICT}`, "u");
const TYPED = "The river gauge at Balthazar rises fast.";
const NO_RULES = "The warning rules could not be loaded.";
const REFUSED = "You may not see these products.";

const ANN = {
  id: "u-1",
  email: "ann@example.test",
  full_name: "Ann",
  is_active: true,
  is_superuser: false,
};

const actions = vi.hoisted(() => ({
  loadProductsAction: vi.fn(),
  loadProductHistoryAction: vi.fn(),
  previewProductAction: vi.fn(),
  saveProductAction: vi.fn(),
  previewProductPdfAction: vi.fn(),
  downloadProductPdfAction: vi.fn(),
}));
vi.mock("@/app/(admin)/wxproducts/product-actions", () => actions);
vi.mock("./eregister-access", () => ({ useEregisterCan: () => () => true }));
const access = vi.hoisted(() => ({ canRaise: true }));
vi.mock("./raise-access", () => ({
  useCanRaiseToWarning: () => access.canRaise,
}));
vi.mock("./warning-raised-note", () => ({ WarningRaisedNote: () => null }));
vi.mock("./cap-forecast-picker", () => ({ CapForecastPicker: () => null }));
vi.mock("./use-ibf-suggestion", () => ({
  useIbfSuggestion: () => ({ status: "failed" }),
}));
vi.mock("@/navigation/cap-desk-navigation", () => ({
  useCapDeskUrl: () => null,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
const escalate = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  capCreateEscalation: () => ({ unwrap: escalate }),
}));

const later = () => {
  let answer: (value?: unknown) => void = () => undefined;
  const promise = new Promise((resolve) => {
    answer = resolve;
  });
  return { answer, promise };
};

beforeEach(() => {
  access.canRaise = true;
  vi.resetAllMocks();
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
  actions.previewProductPdfAction.mockResolvedValue({
    ok: true,
    blob: new Blob(["%PDF"]),
  });
  actions.saveProductAction.mockImplementation(async (input) => ({
    ok: true,
    product: {
      id: input.id,
      kind: input.kind,
      values: { ...input.values, synopsis: "Saved alert" },
      revision: input.expectedRevision + 1,
      publishedRevision: null,
      updatedAt: "2026-10-07T12:00:00Z",
    },
  }));
});

it.each(["the list", "the warning"])(
  "a refused warning keeps its question open when %s is answered first",
  async (first) => {
    const list = later();
    const warning = later();
    actions.loadProductsAction
      .mockResolvedValueOnce({ ok: true, products: [] })
      .mockImplementationOnce(async () => {
        await list.promise;
        return { ok: false, refused: true, error: REFUSED };
      });
    escalate.mockImplementationOnce(async () => {
      await warning.promise;
      throw Object.assign(new Error("refused"), { status: 412 });
    });
    renderWithGmsCatalogue(
      <SessionUserProvider user={ANN}>
        <ProductDesk description="Test." kinds={["marine"]} title="Bulletins" />
      </SessionUserProvider>
    );
    const raise = await screen.findByRole("button", {
      name: "Raise to warning",
    });
    await waitFor(() => expect(raise).toBeEnabled());
    fireEvent.click(raise);
    fireEvent.click(await screen.findByLabelText("orange"));
    fireEvent.change(screen.getByLabelText(REASON), {
      target: { value: TYPED },
    });
    fireEvent.click(screen.getByRole("button", { name: "Raise to warning" }));
    await waitFor(() => expect(escalate).toHaveBeenCalled());
    await waitFor(() =>
      expect(actions.loadProductsAction).toHaveBeenCalledTimes(2)
    );
    const order = first === "the list" ? [list, warning] : [warning, list];
    for (const { answer } of order) {
      await act(async () => answer());
    }

    expect(await screen.findByText(NOT_RAISED)).toBeVisible();
    expect(screen.getByLabelText(REASON)).toHaveValue(TYPED);
    expect(screen.getByLabelText(REASON)).toBeVisible();
    expect(screen.getByLabelText("orange")).toBeChecked();
    // What was read is off the screen at once, and the refusal is on it.
    expect(screen.getByDisplayValue("Saved alert")).not.toBeVisible();
    const [refusal] = screen.getAllByText(REFUSED);
    expect(refusal).toBeVisible();

    // Closed, the hidden desk is cleared.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByDisplayValue("Saved alert")).not.toBeInTheDocument()
    );
    expect(screen.queryByLabelText(REASON)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Raise to warning" })
    ).toBeVisible();
  }
);

it("a refusal clears the desk at once when the question could not be shown", async () => {
  actions.loadProductsAction
    .mockResolvedValueOnce({ ok: true, products: [] })
    .mockResolvedValueOnce({ ok: false, refused: true, error: REFUSED });
  render(
    <GmsCatalogueProvider catalogue={null}>
      <SessionUserProvider user={ANN}>
        <ProductDesk description="Test." kinds={["marine"]} title="Bulletins" />
      </SessionUserProvider>
    </GmsCatalogueProvider>
  );
  const raise = await screen.findByRole("button", { name: "Raise to warning" });
  await waitFor(() => expect(raise).toBeEnabled());
  const messages = screen.queryAllByText(NO_RULES).length;
  fireEvent.click(raise);
  await waitFor(() =>
    expect(screen.getAllByText(NO_RULES)).toHaveLength(messages + 1)
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

  expect(await screen.findByText(REFUSED)).toBeInTheDocument();
  expect(actions.saveProductAction).toHaveBeenCalled();
  expect(screen.queryByDisplayValue("Saved alert")).not.toBeInTheDocument();
});

it("rights that end while the question is open do not close it", async () => {
  actions.loadProductsAction.mockResolvedValue({ ok: true, products: [] });
  const desk = () => (
    <SessionUserProvider user={ANN}>
      <ProductDesk description="Test." kinds={["marine"]} title="Bulletins" />
    </SessionUserProvider>
  );
  const { rerender } = renderWithGmsCatalogue(desk());
  const raise = await screen.findByRole("button", { name: "Raise to warning" });
  await waitFor(() => expect(raise).toBeEnabled());
  fireEvent.click(raise);
  fireEvent.change(await screen.findByLabelText(REASON), {
    target: { value: TYPED },
  });
  const confirm = screen.getByRole("button", { name: "Raise to warning" });
  expect(confirm).toBeEnabled();
  access.canRaise = false;
  rerender(desk());
  expect(screen.getByLabelText(REASON)).toHaveValue(TYPED);
  expect(screen.getByText(NO_LONGER)).toBeVisible();
  expect(confirm).toBeDisabled();
  fireEvent.click(confirm);
  expect(actions.saveProductAction).not.toHaveBeenCalled();
  expect(escalate).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Raise to warning" })
    ).not.toBeInTheDocument()
  );
});

it("says in the question why the alert could not be saved", async () => {
  actions.loadProductsAction.mockResolvedValue({ ok: true, products: [] });
  actions.saveProductAction.mockResolvedValue({ ok: false, error: CONFLICT });
  renderWithGmsCatalogue(
    <SessionUserProvider user={ANN}>
      <ProductDesk description="Test." kinds={["marine"]} title="Bulletins" />
    </SessionUserProvider>
  );
  const raise = await screen.findByRole("button", { name: "Raise to warning" });
  await waitFor(() => expect(raise).toBeEnabled());
  fireEvent.click(raise);
  await screen.findByLabelText(REASON);
  fireEvent.click(screen.getByRole("button", { name: "Raise to warning" }));
  expect(await screen.findByText(CONFLICT_SHOWN)).toBeVisible();
  expect(escalate).not.toHaveBeenCalled();
});
