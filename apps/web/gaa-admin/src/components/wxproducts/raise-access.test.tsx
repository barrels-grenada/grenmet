import { SessionUserProvider } from "@barrelsgd/auth";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { GmsCatalogueProvider } from "@/components/cap/gms-catalogue";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";

const mocks = vi.hoisted(() => ({ access: vi.fn() }));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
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

function grant(keys: string[], isSuperuser = false, scoped: string[] = []) {
  mocks.access.mockReturnValue({
    data: {
      is_superuser: isSuperuser,
      all_scope_permission_keys: keys,
      permission_keys: [...keys, ...scoped],
    },
  });
}

async function renderBulletins() {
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
  await waitFor(() => expect(save).toBeEnabled());
}

beforeEach(() => mocks.access.mockReset());

it("shows Raise to warning to a holder of cap.alert.escalate", async () => {
  grant(["cap.alert.escalate"]);
  await renderBulletins();
  expect(screen.getByRole("button", RAISE)).toBeInTheDocument();
});

it("shows it to a superuser", async () => {
  grant([], true);
  await renderBulletins();
  expect(screen.getByRole("button", RAISE)).toBeInTheDocument();
});

it("hides it without the key, even with other CAP keys", async () => {
  grant(["cap.alert.read", "cap.alert.import", "wxproducts.products.write"]);
  await renderBulletins();
  expect(screen.queryByRole("button", RAISE)).not.toBeInTheDocument();
});

it("hides it for a department-scoped grant (in permission_keys only)", async () => {
  grant([], false, ["cap.alert.escalate"]);
  await renderBulletins();
  expect(screen.queryByRole("button", RAISE)).not.toBeInTheDocument();
});

it("hides it while access is still loading", async () => {
  mocks.access.mockReturnValue({ data: undefined });
  await renderBulletins();
  expect(screen.queryByRole("button", RAISE)).not.toBeInTheDocument();
});
