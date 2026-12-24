import type { NhcContent } from "@barrelsgd/api-client";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/test/signed-in";
import { AviationDraft } from "./aviation-draft";
import { NhcContentView } from "./nhc-content";
import { NhcWorkspace } from "./nhc-workspace";

const mocks = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<typeof import("@barrelsgd/api-client")>()),
  useAuthGetEffectiveAccess: () => ({
    data: { is_superuser: false, permission_keys: mocks.keys },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));

beforeEach(() => {
  mocks.keys = [];
});
afterEach(cleanup);

const grid = {
  edition: { id: "e1", kind: "grid", title: "Grid", assets: [] },
  text: "",
  decoded: { records: [] },
} as unknown as NhcContent;

it("disables the NHC pull without nhc.pulls.create and enables it with it", () => {
  const view = render(<NhcWorkspace archive={null} query="" />);
  const button = () =>
    screen.getByRole("button", { name: "Pull latest NHC products" });
  expect(button()).toHaveProperty("disabled", true);
  mocks.keys = ["nhc.points.sample", "wxproducts.products.draft"];
  view.rerender(<NhcWorkspace archive={null} query="" />);
  expect(button()).toHaveProperty("disabled", true);
  mocks.keys = ["nhc.pulls.create"];
  view.rerender(<NhcWorkspace archive={null} query="" />);
  expect(button()).toHaveProperty("disabled", false);
});

it("gates grid sampling on nhc.points.sample", () => {
  const view = render(<NhcContentView content={grid} />);
  const button = () =>
    screen.getByRole("button", { name: "Get native-cell values" });
  expect(button()).toHaveProperty("disabled", true);
  mocks.keys = ["nhc.pulls.create"];
  view.rerender(<NhcContentView content={grid} />);
  expect(button()).toHaveProperty("disabled", true);
  mocks.keys = ["nhc.points.sample"];
  view.rerender(<NhcContentView content={grid} />);
  expect(button()).toHaveProperty("disabled", false);
});

it("gates Save draft on wxproducts.products.draft", () => {
  const view = render(<AviationDraft />);
  const button = () => screen.getByRole("button", { name: "Save draft" });
  mocks.keys = ["wxproducts.products.publish"];
  view.rerender(<AviationDraft />);
  expect(button()).toHaveProperty("disabled", true);
  mocks.keys = ["wxproducts.products.draft"];
  view.rerender(<AviationDraft />);
  // Still disabled until a message is typed: the key alone is not enough.
  expect(button()).toHaveProperty("disabled", true);
});
