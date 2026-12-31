import { SessionUserProvider } from "@barrelsgd/auth";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { GmsCatalogueProvider } from "@/components/cap/gms-catalogue";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";

const mocks = vi.hoisted(() => ({ access: vi.fn() }));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  almanacGetTides: () => ({ unwrap: async () => ({ events: [] }) }),
  useAuthGetEffectiveAccess: () => mocks.access(),
}));
vi.mock("@/app/(admin)/wxproducts/product-actions", () => ({
  loadProductsAction: vi.fn(async () => ({ ok: true, products: [] })),
  loadProductHistoryAction: vi.fn(),
  previewProductAction: vi.fn(),
  saveProductAction: vi.fn(),
  previewProductPdfAction: vi.fn(),
  downloadProductPdfAction: vi.fn(),
}));

import { ProductDesk } from "./product-desk";

const RAISE = { name: "Raise to warning" };
const ESCALATE = "cap.alert.escalate";
const DRAFT = "wxproducts.products.draft";

function grant(keys: string[], isSuperuser = false, scoped: string[] = []) {
  mocks.access.mockReturnValue({
    data: {
      is_superuser: isSuperuser,
      all_scope_permission_keys: keys,
      permission_keys: [...keys, ...scoped],
    },
  });
}

async function renderBulletins(waitForSave = true) {
  render(
    <GmsCatalogueProvider catalogue={gmsCatalogueFixture}>
      <SessionUserProvider
        user={{
          id: "u-1",
          email: "forecaster@gms.gd",
          full_name: "Forecaster",
          is_active: true,
          is_superuser: false,
        }}
      >
        <ProductDesk description="Test." kinds={["marine"]} title="Bulletins" />
      </SessionUserProvider>
    </GmsCatalogueProvider>
  );
  const save = await screen.findByRole("button", { name: "Save draft" });
  if (waitForSave) {
    await waitFor(() => expect(save).toBeEnabled());
  }
}

beforeEach(() => mocks.access.mockReset());

it("shows Raise to warning to a holder of cap.alert.escalate", async () => {
  grant([ESCALATE, DRAFT]);
  await renderBulletins();
  const raise = screen.getByRole("button", RAISE);
  expect(raise).toBeInTheDocument();
  expect(raise).toBeEnabled();
});

it("shows it disabled to a holder of escalate without wxproducts.products.draft", async () => {
  grant([ESCALATE]);
  render(
    <GmsCatalogueProvider catalogue={gmsCatalogueFixture}>
      <SessionUserProvider
        user={{
          id: "u-1",
          email: "forecaster@gms.gd",
          full_name: "Forecaster",
          is_active: true,
          is_superuser: false,
        }}
      >
        <ProductDesk description="Test." kinds={["marine"]} title="Bulletins" />
      </SessionUserProvider>
    </GmsCatalogueProvider>
  );
  expect(await screen.findByRole("button", RAISE)).toBeDisabled();
});

it("hides it from a holder of draft without cap.alert.escalate", async () => {
  grant([DRAFT]);
  await renderBulletins();
  expect(screen.queryByRole("button", RAISE)).not.toBeInTheDocument();
});

it("shows it to a superuser", async () => {
  grant([DRAFT], true);
  await renderBulletins();
  expect(screen.getByRole("button", RAISE)).toBeInTheDocument();
});

it("hides it without the key, even with other CAP keys", async () => {
  grant(["cap.alert.read", "cap.alert.import", DRAFT]);
  await renderBulletins();
  expect(screen.queryByRole("button", RAISE)).not.toBeInTheDocument();
});

it("hides it for a department-scoped grant (in permission_keys only)", async () => {
  grant([DRAFT], false, [ESCALATE]);
  await renderBulletins();
  expect(screen.queryByRole("button", RAISE)).not.toBeInTheDocument();
});

it("hides it while access is still loading", async () => {
  mocks.access.mockReturnValue({ data: undefined });
  // The desk keeps Save draft disabled until access loads, so do not wait on it.
  await renderBulletins(false);
  expect(screen.queryByRole("button", RAISE)).not.toBeInTheDocument();
});
