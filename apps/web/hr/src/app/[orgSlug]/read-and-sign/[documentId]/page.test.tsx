import type { ReadSignDocumentPublic } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadReadSignDocument, loadReadSignReaders } from "@/lib/hr-read-sign";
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
  loadReadSignDocument: vi.fn(),
  loadReadSignDocuments: vi.fn(),
  loadReadSignReaders: vi.fn(),
}));
vi.mock("../actions", () => ({
  publishReadSignAction: vi.fn(),
  remindReadSignAction: vi.fn(),
  withdrawReadSignAction: vi.fn(),
}));

const ID = "44444444-4444-4444-8444-444444444444";
const EVERYBODY = "Everybody you can see has confirmed it.";
const VERSION_ONE = /^Version 1, put out/u;
const VERSION_TWO = /^Version 2, put out/u;

const ORG = "11111111-1111-4111-8111-111111111111";

function mockDocument(changes: Partial<ReadSignDocumentPublic> = {}) {
  const document: ReadSignDocumentPublic = {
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
    organisation_id: ORG,
    published_at: "2026-12-01T10:00:00Z",
    title: "Ramp procedure",
    version_id: ID,
    version_number: 1,
    withdrawn_at: null,
    ...changes,
  };
  vi.mocked(loadReadSignDocument).mockResolvedValue({
    ok: true,
    value: document,
  });
  return document;
}

function mockReaders(count: number, document: ReadSignDocumentPublic) {
  vi.mocked(loadReadSignReaders).mockResolvedValue({
    ok: true,
    value: { count, data: [], document, page: 1, size: 20 },
  });
}

async function show(page?: string, waiting = "1") {
  render(
    await DocumentPage({
      params: Promise.resolve({ documentId: ID, orgSlug: "gaa" }),
      searchParams: Promise.resolve({ page, waiting }),
    })
  );
}

beforeEach(() => {
  vi.mocked(loadReadSignReaders).mockReset();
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
    mockReaders(25, mockDocument());
    await show("7");
    expect(screen.queryByText(EVERYBODY)).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to the last page" })
    ).toHaveAttribute("href", `/gaa/read-and-sign/${ID}?page=2&waiting=1`);
  });

  it("is not found under another organisation of the same person", async () => {
    mockDocument({ organisation_id: "another-organisation" });
    await expect(show()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(loadReadSignReaders).not.toHaveBeenCalled();
  });

  it("says so when nobody waits", async () => {
    mockReaders(0, mockDocument());
    await show();
    expect(screen.getByText(EVERYBODY)).toBeInTheDocument();
  });

  it("opens for somebody who may act on it but not see who confirmed", async () => {
    mockDocument({ can_withdraw: true, confirmed: null, needed: null });
    await show();
    expect(
      screen.getByRole("heading", { name: "Ramp procedure" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Withdraw" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Who has confirmed")).not.toBeInTheDocument();
    expect(loadReadSignReaders).not.toHaveBeenCalled();
  });

  it("shows the version that the readers are of, when a new one came out", async () => {
    const document = mockDocument({ version_number: 1 });
    mockReaders(3, { ...document, confirmed: 4, version_number: 2 });
    await show();
    expect(screen.getByText(VERSION_TWO)).toBeInTheDocument();
    expect(screen.queryByText(VERSION_ONE)).not.toBeInTheDocument();
  });

  it("does not say that everybody confirmed a new version they may not see", async () => {
    const document = mockDocument({ version_number: 1 });
    mockReaders(0, {
      ...document,
      confirmed: null,
      needed: null,
      version_number: 2,
    });
    await show();
    expect(screen.getByText(VERSION_TWO)).toBeInTheDocument();
    expect(screen.queryByText(EVERYBODY)).not.toBeInTheDocument();
    expect(screen.queryByText("Who has confirmed")).not.toBeInTheDocument();
  });

  it("speaks only of the people this viewer may see when nobody has to confirm", async () => {
    const document = mockDocument({ confirmed: 0, needed: 0 });
    mockReaders(0, document);
    await show(undefined, "");
    expect(
      screen.getByText("Nobody you can see has to read it.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Nobody you can see has to confirm it")
    ).toBeInTheDocument();
  });

  it("keeps the document on the page when the readers do not load", async () => {
    mockDocument();
    vi.mocked(loadReadSignReaders).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    await show();
    expect(
      screen.getByRole("heading", { name: "Ramp procedure" })
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load who has confirmed"
    );
  });
});
