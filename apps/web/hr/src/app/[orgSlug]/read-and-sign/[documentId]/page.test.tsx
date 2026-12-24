import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadReadSignReaders } from "@/lib/hr-read-sign";
import DocumentPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-read-sign", () => ({
  READ_SIGN_PAGE_SIZE: 20,
  loadReadSignDocuments: vi.fn(),
  loadReadSignReaders: vi.fn(),
}));
vi.mock("../actions", () => ({
  publishReadSignAction: vi.fn(),
  remindReadSignAction: vi.fn(),
  withdrawReadSignAction: vi.fn(),
}));

const ID = "44444444-4444-4444-8444-444444444444";
const EVERYBODY = "Everybody has confirmed it.";

const ORG = "11111111-1111-4111-8111-111111111111";

async function show(count: number, page?: string, organisation = ORG) {
  vi.mocked(loadReadSignReaders).mockResolvedValue({
    ok: true,
    value: {
      count,
      data: [],
      document: {
        can_publish: false,
        can_remind: false,
        can_withdraw: false,
        change_note: null,
        confirmed: 0,
        departments: [],
        due_on: "2099-01-01",
        everyone: true,
        id: ID,
        needed: 25,
        organisation_id: organisation,
        published_at: "2026-12-01T10:00:00Z",
        title: "Ramp procedure",
        version_id: ID,
        version_number: 1,
        withdrawn_at: null,
      },
      page: Number(page ?? 1),
      size: 20,
    },
  });
  render(
    await DocumentPage({
      params: Promise.resolve({ documentId: ID, orgSlug: "gaa" }),
      searchParams: Promise.resolve({ page, waiting: "1" }),
    })
  );
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        slug: "gaa",
        name: "Grenada Airports Authority",
        scope: "ALL",
      },
    ],
  });
});

describe("One document to sign (/<orgSlug>/read-and-sign/<id>)", () => {
  it("never says that everybody confirmed on a page past the end", async () => {
    await show(25, "7");
    expect(screen.queryByText(EVERYBODY)).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to the last page" })
    ).toHaveAttribute("href", `/gaa/read-and-sign/${ID}?page=2&waiting=1`);
  });

  it("is not found under another organisation of the same person", async () => {
    await expect(show(25, "1", "another-organisation")).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
  });

  it("says so when nobody waits", async () => {
    await show(0);
    expect(screen.getByText(EVERYBODY)).toBeInTheDocument();
  });
});
