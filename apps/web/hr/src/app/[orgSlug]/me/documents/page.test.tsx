import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyDocuments } from "@/lib/hr-my-documents";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import MyDocumentsPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-my-documents", () => ({ loadMyDocuments: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};

const DOC_ID = "44444444-4444-4444-8444-444444444444";

function doc(overrides: Record<string, unknown>) {
  return {
    id: DOC_ID,
    title: "Employment contract",
    category: "CONTRACT",
    expiry_date: null,
    ...overrides,
  };
}

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyDocuments).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("my documents (/<orgSlug>/me/documents)", () => {
  it("lists documents with a download link through this app", async () => {
    vi.mocked(loadMyDocuments).mockResolvedValue({
      ok: true,
      list: {
        can_upload: false,
        count: 1,
        page: 1,
        size: 50,
        data: [doc({ expiry_date: "2027-03-01", category: "LICENCE" })],
      } as never,
    });
    render(await MyDocumentsPage(params("gaa")));
    expect(loadMyDocuments).toHaveBeenCalledWith("tok-1", GAA.id);
    const rows = within(
      screen.getByRole("list", { name: "Documents" })
    ).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Employment contract");
    expect(rows[0]).toHaveTextContent("Licence · expires 1 March 2027");
    expect(
      screen.getByRole("link", { name: "Download Employment contract" })
    ).toHaveAttribute("href", `/gaa/me/documents/${DOC_ID}/download`);
  });

  it("says plainly when there are none", async () => {
    vi.mocked(loadMyDocuments).mockResolvedValue({
      ok: true,
      list: {
        can_upload: false,
        count: 0,
        page: 1,
        size: 50,
        data: [],
      } as never,
    });
    render(await MyDocumentsPage(params("gaa")));
    expect(screen.getByText("No documents yet.")).toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadMyDocuments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await MyDocumentsPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your documents"
    );
    expect(screen.queryByText("No documents yet.")).not.toBeInTheDocument();
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await MyDocumentsPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyDocuments).not.toHaveBeenCalled();
  });
});
