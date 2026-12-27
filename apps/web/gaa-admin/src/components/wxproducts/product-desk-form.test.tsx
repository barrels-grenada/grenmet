import { SessionUserProvider } from "@barrelsgd/auth";
import {
  render as baseRender,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { GmsCatalogueProvider } from "@/components/cap/gms-catalogue";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";
import { ProductDesk } from "./product-desk";

vi.mock("./eregister-access", () => ({
  useEregisterCan: () => () => true,
}));

// Form-level behaviour of the validation summary and the sticky action bar.

const PUBLICATION_CONFIRMATION = /checked the content/u;

const actions = vi.hoisted(() => ({
  loadProductsAction: vi.fn(),
  loadProductHistoryAction: vi.fn(),
  previewProductAction: vi.fn(),
  saveProductAction: vi.fn(),
  previewProductPdfAction: vi.fn(),
  downloadProductPdfAction: vi.fn(),
}));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  almanacGetAstronomy: () => ({
    unwrap: async () => ({ days: [], phases: [] }),
  }),
  almanacGetTides: () => ({ unwrap: async () => ({ events: [] }) }),
  useAuthGetEffectiveAccess: () => ({
    data: {
      is_superuser: false,
      all_scope_permission_keys: [],
      permission_keys: [],
    },
  }),
}));
vi.mock("@/app/(admin)/wxproducts/product-actions", () => actions);
vi.mock("@barrelsgd/gms/components/product-content", () => ({
  ProductContentView: ({
    content,
  }: {
    content: { values: Record<string, string> };
  }) => <p>{content.values.summary}</p>,
}));

const WEATHER_PROBLEM = "Weather: Weather forecast is required";

function render(ui: ReactElement) {
  return baseRender(
    <GmsCatalogueProvider catalogue={gmsCatalogueFixture}>
      <SessionUserProvider
        user={{
          id: "u-1",
          email: "forecaster@gms.gd",
          full_name: "Signed In Forecaster",
          is_active: true,
          is_superuser: false,
        }}
      >
        {ui}
      </SessionUserProvider>
    </GmsCatalogueProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  actions.loadProductsAction.mockResolvedValue({ ok: true, products: [] });
  actions.previewProductPdfAction.mockResolvedValue({
    ok: true,
    blob: new Blob(["%PDF"]),
  });
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});

async function openEditor() {
  render(
    <ProductDesk
      description="Test desk."
      kinds={["morning"]}
      title="Forecasts"
    />
  );
  const button = await screen.findByRole("button", {
    name: "Validate and preview",
  });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

it("moves focus to the summary, links each problem to its field and shows it inline", async () => {
  actions.previewProductAction.mockResolvedValue({
    ok: true,
    preview: {
      values: {},
      errors: [WEATHER_PROBLEM, "The whole forecast needs another look"],
      checked_at: "2026-10-07T12:00:00Z",
    },
  });
  fireEvent.click(await openEditor());
  const summary = await screen.findByRole("alert", {
    name: "There is a problem",
  });
  await waitFor(() => expect(summary).toHaveFocus());
  expect(
    within(summary).getByText("The whole forecast needs another look")
  ).toBeInTheDocument();

  const field = document.getElementById("morning-summary");
  if (!field) throw new Error("the weather forecast field is not rendered");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveAccessibleDescription(WEATHER_PROBLEM);

  // Move focus away, then follow the link back to the field.
  screen.getByRole("button", { name: "Save draft" }).focus();
  fireEvent.click(within(summary).getByRole("link", { name: WEATHER_PROBLEM }));
  await waitFor(() => expect(field).toHaveFocus());
});

it("keeps the action bar sticky and Publish disabled while a failed save leaves problems", async () => {
  actions.previewProductAction.mockImplementation(async ({ values }) => ({
    ok: true,
    preview: { values, errors: [], checked_at: "2026-09-17T12:00:00Z" },
  }));
  actions.saveProductAction.mockResolvedValue({
    ok: false,
    error: WEATHER_PROBLEM,
  });
  fireEvent.click(await openEditor());
  await screen.findByRole("region", { name: "Publication preview" });
  fireEvent.click(
    screen.getByRole("checkbox", { name: PUBLICATION_CONFIRMATION })
  );
  const bar = screen.getByRole("region", { name: "Product actions" });
  expect(
    within(bar).getByRole("button", { name: "Publish to GMS" })
  ).toBeEnabled();

  fireEvent.click(within(bar).getByRole("button", { name: "Save draft" }));
  await screen.findByRole("alert", { name: "There is a problem" });

  expect(bar).toHaveClass("sticky", "bottom-0");
  expect(within(bar).getByRole("button", { name: "1 problem" })).toBeVisible();
  expect(
    within(bar).getByRole("button", { name: "Publish to GMS" })
  ).toBeDisabled();
});

/** Previews a forecast with these values, confirms it and presses Publish. */
async function pressPublish(kind: "morning" | "evening", values: object) {
  actions.previewProductAction.mockImplementation(async (sent) => ({
    ok: true,
    preview: {
      values: { ...sent.values, ...values },
      errors: [],
      checked_at: "2026-09-17T12:00:00Z",
    },
  }));
  actions.saveProductAction.mockResolvedValue({ ok: false, error: "Stop" });
  render(<ProductDesk description="Desk." kinds={[kind]} title="Forecasts" />);
  const check = await screen.findByRole("button", {
    name: "Validate and preview",
  });
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: PUBLICATION_CONFIRMATION })
  );
  fireEvent.click(screen.getByRole("button", { name: "Publish to GMS" }));
}
const published = () => actions.saveProductAction.mock.calls[0]?.[0];

it("asks for a missing chance of rain and publishes with the answer or without", async () => {
  await pressPublish("evening", {
    issuedAt: "2026-11-09T18:00",
    day2RainChance: "High",
  });
  const dialog = await screen.findByRole("alertdialog", {
    name: "No chance of rain entered",
  });
  expect(actions.saveProductAction).not.toHaveBeenCalled();
  expect(
    within(dialog)
      .getAllByRole("combobox")
      .map((box) => box.closest("label")?.firstChild?.textContent)
  ).toEqual([
    "Tonight, Mon 9 Nov",
    "Day 1, Tue 10 Nov",
    "Day 3, Thu 12 Nov",
    "Day 4, Fri 13 Nov",
  ]);
  expect(dialog).toHaveTextContent(
    "The forecast goes out as in the preview you checked."
  );
  fireEvent.change(
    within(dialog).getByRole("combobox", { name: "Day 1, Tue 10 Nov" }),
    { target: { value: "Medium" } }
  );
  // What the checked preview did not show is read back before it goes out.
  expect(
    within(dialog)
      .getAllByRole("listitem")
      .map((item) => item.textContent)
  ).toEqual(["Day 1, Tue 10 Nov: Medium"]);
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Publish forecast" })
  );
  await waitFor(() => expect(actions.saveProductAction).toHaveBeenCalledOnce());
  expect(published()).toMatchObject({
    action: "publish",
    values: {
      rainChance: "Not given",
      day1RainChance: "Medium",
      day2RainChance: "High",
      day3RainChance: "Not given",
      day4RainChance: "Not given",
    },
  });
});

it.each(["Low", "Not given"])(
  "publishes at once with the chance of rain set to %s",
  async (rainChance) => {
    await pressPublish("morning", { rainChance });
    await waitFor(() =>
      expect(actions.saveProductAction).toHaveBeenCalledOnce()
    );
    expect(published().values.rainChance).toBe(rainChance);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  }
);

it("keeps the answers about the chance of rain when publishing fails", async () => {
  await pressPublish("morning", {});
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.change(within(dialog).getByRole("combobox"), {
    target: { value: "High" },
  });
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Publish forecast" })
  );
  await screen.findByRole("alert", { name: "There is a problem" });
  const publish = screen.getByRole("button", { name: "Publish to GMS" });
  await waitFor(() => expect(publish).toBeEnabled());

  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(actions.saveProductAction).toHaveBeenCalledTimes(2)
  );
  expect(actions.saveProductAction.mock.calls[1]?.[0]).toMatchObject({
    action: "draft",
    values: { rainChance: "High" },
  });

  const check = screen.getByRole("button", { name: "Validate and preview" });
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  await waitFor(() =>
    expect(actions.previewProductAction).toHaveBeenCalledTimes(2)
  );
  expect(
    actions.previewProductAction.mock.calls[1]?.[0].values.rainChance
  ).toBe("High");
});
