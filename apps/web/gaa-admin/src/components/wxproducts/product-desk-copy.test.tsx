import { SessionUserProvider } from "@barrelsgd/auth";
import { emptyProduct } from "@barrelsgd/gms/products";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithGmsCatalogue as render } from "@/test/with-gms-catalogue";
import { ProductDesk } from "./product-desk";

// A copy against the real warning picker, which the other desk tests replace.

const actions = vi.hoisted(() => ({
  loadProductsAction: vi.fn(),
  loadProductHistoryAction: vi.fn(),
  previewProductAction: vi.fn(),
  saveProductAction: vi.fn(),
  previewProductPdfAction: vi.fn(),
  downloadProductPdfAction: vi.fn(),
}));
vi.mock("@/app/(admin)/wxproducts/product-actions", () => actions);
vi.mock("./eregister-access", () => ({
  useEregisterCan: () => () => true,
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

const START_FROM = /^Start from /u;
const INSTRUCTION = /instruction:/iu;
const uuid = "11111111-1111-4111-8111-111111111111";
const alert = {
  id: uuid,
  identifier: "test-warning",
  sender: "GMS",
  sent: "2026-09-17T12:00:00Z",
  status: "Actual",
  msg_type: "Alert",
  scope: "Public",
  lifecycle_state: "PUBLISHED",
  created_by_user_id: uuid,
  created_at: "2026-09-17T12:00:00Z",
  updated_at: "2026-09-17T12:00:00Z",
  info: [
    {
      id: uuid,
      sequence: 0,
      event: "Rain",
      headline: "Heavy rain",
      description: "Rain expected.",
      instruction: "Avoid flooded roads.",
      areas: [],
    },
  ],
};
const alerts = () => Response.json({ data: [alert], count: 1 });

beforeEach(() => {
  actions.loadProductsAction.mockResolvedValue({
    ok: true,
    products: [
      {
        id: "9a517fe0-a25b-4f12-a2b4-eaaed8116015",
        kind: "morning",
        values: {
          ...emptyProduct("morning", "2026-01-01"),
          summary: "Copied wording.",
        },
        revision: 2,
        publishedRevision: 2,
        updatedAt: "2026-01-01T11:00:00Z",
      },
    ],
  });
});
afterEach(() => vi.unstubAllGlobals());

it("ignores warning text that arrives after the copy", async () => {
  let answer: (response: Response) => void = () => undefined;
  const late = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  // The picker reads once when it opens and again before it inserts.
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(alerts())
    .mockReturnValueOnce(late);
  vi.stubGlobal("fetch", fetcher);
  render(
    <SessionUserProvider
      user={{
        id: "u-1",
        email: "forecaster@example.test",
        full_name: "Signed In Forecaster",
        is_active: true,
        is_superuser: false,
      }}
    >
      <ProductDesk
        description="Test desk."
        kinds={["morning"]}
        title="Forecasts"
      />
    </SessionUserProvider>
  );
  const start = await screen.findByRole("button", { name: START_FROM });
  fireEvent.click(screen.getByRole("button", { name: "Insert warning text" }));
  fireEvent.change(await screen.findByLabelText("CAP alert"), {
    target: { value: `${uuid}/${uuid}` },
  });
  fireEvent.click(screen.getByLabelText(INSTRUCTION));
  fireEvent.click(screen.getByRole("button", { name: "Add selected text" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(start);
  await act(async () => {
    answer(alerts());
    await late;
  });

  expect(
    screen.queryByDisplayValue("Avoid flooded roads.", { exact: false })
  ).toBeNull();
  expect(
    screen.getByDisplayValue("Copied wording.", { exact: true })
  ).toBeInTheDocument();
});
