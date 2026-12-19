import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openMyScreen } from "@/components/my-screen";
import SetupBalanceImportPage from "./page";

vi.mock("@/components/my-screen", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openMyScreen: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/setup/balance-import/actions", () => ({
  importBalancesAction: vi.fn(),
}));

const SOURCE_LABEL = /Source of the figures/u;
const BACK_LINK = /Back to HR setup/u;
const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };

beforeEach(() => {
  vi.mocked(openMyScreen).mockReset();
});

describe("setup balance import page", () => {
  it("renders the form with both submit buttons", async () => {
    vi.mocked(openMyScreen).mockResolvedValue({
      ready: true,
      accessToken: "tok",
      organisation: ORG,
      organisations: [ORG],
    } as never);
    render(
      await SetupBalanceImportPage({
        params: Promise.resolve({ orgSlug: "gaa" }),
      })
    );
    expect(
      screen.getByRole("heading", { name: "Import leave balances" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText(SOURCE_LABEL)).toBeRequired();
    expect(screen.getByRole("button", { name: "Check file" })).toHaveAttribute(
      "value",
      "check"
    );
    expect(
      screen.getByRole("button", { name: "Post balances" })
    ).toHaveAttribute("value", "apply");
    expect(screen.getByRole("link", { name: BACK_LINK })).toHaveAttribute(
      "href",
      "/gaa/setup"
    );
  });

  it("returns the gate page when the slug is not allowed", async () => {
    vi.mocked(openMyScreen).mockResolvedValue({
      ready: false,
      page: <p>No access to this organisation</p>,
    });
    render(
      await SetupBalanceImportPage({
        params: Promise.resolve({ orgSlug: "x" }),
      })
    );
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
  });
});
