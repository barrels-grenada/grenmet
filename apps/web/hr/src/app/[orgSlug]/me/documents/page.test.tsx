import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  findDocumentPerson,
  loadDocument,
  loadDocumentPeople,
  loadDocuments,
} from "@/lib/hr-documents";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import PersonDocumentPage from "../../documents/[userId]/[documentId]/page";
import PersonUploadPage from "../../documents/[userId]/new/page";
import PersonDocumentsPage from "../../documents/[userId]/page";
import StaffDocumentsPage from "../../documents/page";
import MyDocumentPage from "./[documentId]/page";
import UploadPage from "./new/page";
import MyDocumentsPage from "./page";

const ME = "22222222-2222-4222-8222-222222222222";
const PERSON = "33333333-3333-4333-8333-333333333333";
const DOC_ID = "44444444-4444-4444-8444-444444444444";
const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
  slug: "gaa",
};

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
vi.mock("@/lib/hr-documents", () => ({
  findDocumentPerson: vi.fn(),
  loadDocument: vi.fn(),
  loadDocumentPeople: vi.fn(),
  loadDocuments: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/me/documents/actions", () => ({
  archiveDocumentAction: vi.fn(),
  updateDocumentAction: vi.fn(),
  uploadDocumentAction: vi.fn(),
}));

function doc(overrides: Record<string, unknown> = {}) {
  return {
    archived_at: null,
    can_manage: false,
    category: "CONTRACT",
    expiry_date: null,
    id: DOC_ID,
    organisation_id: GAA.id,
    original_filename: "contract.pdf",
    size_bytes: 2_000_000,
    title: "Employment contract",
    user_id: ME,
    ...overrides,
  };
}

function listed(data: unknown[], extra: Record<string, unknown> = {}) {
  vi.mocked(loadDocuments).mockResolvedValue({
    ok: true,
    value: {
      can_upload: false,
      count: data.length,
      data,
      page: 1,
      size: 20,
      ...extra,
    } as never,
  });
}

function found(value: unknown) {
  vi.mocked(loadDocument).mockResolvedValue({
    ok: true,
    value: value as never,
  });
}

function props<T extends object>(params: T, search: object = {}) {
  return {
    params: Promise.resolve({ orgSlug: "gaa", ...params }),
    searchParams: Promise.resolve(search),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(findDocumentPerson).mockResolvedValue("Ana Bee");
  listed([]);
});

describe("my documents (/<orgSlug>/me/documents)", () => {
  it("lists documents with a download link through this app", async () => {
    listed([doc({ category: "LICENCE", expiry_date: "2027-03-01" })]);
    render(await MyDocumentsPage(props({})));
    expect(loadDocuments).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({ organisationId: GAA.id, userId: undefined })
    );
    const [row] = within(
      screen.getByRole("list", { name: "Documents" })
    ).getAllByRole("listitem");
    expect(row).toHaveTextContent("Employment contract");
    expect(row).toHaveTextContent("Licence · expires 1 March 2027");
    expect(row).toHaveTextContent("contract.pdf, 1.9 MB");
    expect(
      screen.getByRole("link", { name: "Download Employment contract" })
    ).toHaveAttribute("href", `/gaa/me/documents/${DOC_ID}/download`);
  });

  it("offers uploading and changing only where the API allows them", async () => {
    listed([doc()]);
    const { unmount } = render(await MyDocumentsPage(props({})));
    expect(screen.queryByText("Upload a document")).not.toBeInTheDocument();
    expect(screen.queryByText("Change")).not.toBeInTheDocument();
    unmount();
    listed([doc({ can_manage: true })], { can_upload: true });
    render(await MyDocumentsPage(props({})));
    expect(
      screen.getByRole("link", { name: "Upload a document" })
    ).toHaveAttribute("href", "/gaa/me/documents/new");
    expect(
      screen.getByRole("link", { name: "Change Employment contract" })
    ).toHaveAttribute("href", `/gaa/me/documents/${DOC_ID}`);
  });

  it("passes the choice on and keeps it in the page links", async () => {
    listed([doc()], { count: 45 });
    render(
      await MyDocumentsPage(
        props({}, { archived: "on", category: "CONTRACT", page: "2" })
      )
    );
    expect(loadDocuments).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({ archived: true, category: "CONTRACT", page: 2 })
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/gaa/me/documents?archived=on&category=CONTRACT&page=3"
    );
  });

  it("leaves archived documents out of an expiry choice", async () => {
    listed([
      doc({ expiry_date: "2020-01-01", title: "Old licence" }),
      doc({
        archived_at: "2026-01-01T00:00:00Z",
        expiry_date: "2020-01-01",
        id: PERSON,
        title: "Archived licence",
      }),
    ]);
    render(await MyDocumentsPage(props({}, { expiry: "expired" })));
    expect(screen.getByText("Old licence")).toBeInTheDocument();
    expect(screen.queryByText("Archived licence")).not.toBeInTheDocument();
  });

  it("says plainly when there are none", async () => {
    render(await MyDocumentsPage(props({})));
    expect(screen.getByText("No documents yet.")).toBeInTheDocument();
  });

  it("shows only fixed notices", async () => {
    const { unmount } = render(
      await MyDocumentsPage(props({}, { done: "uploaded" }))
    );
    expect(screen.getByRole("status")).toHaveTextContent("Document uploaded.");
    unmount();
    render(await MyDocumentsPage(props({}, { done: "toString" })));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadDocuments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await MyDocumentsPage(props({})));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the documents"
    );
    expect(screen.queryByText("No documents yet.")).not.toBeInTheDocument();
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await MyDocumentsPage(props({ orgSlug: "other" })));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadDocuments).not.toHaveBeenCalled();
  });
});

describe("uploading and changing", () => {
  it("shows the upload form only to people who may upload", async () => {
    const { unmount } = render(await UploadPage(props({})));
    expect(screen.getByRole("alert")).toHaveTextContent("cannot upload");
    unmount();
    listed([], { can_upload: true });
    render(await UploadPage(props({})));
    expect(
      screen.getByRole("form", { name: "Upload a document" })
    ).toBeInTheDocument();
  });

  it("opens an own document with its details filled in", async () => {
    found(doc({ can_manage: true, reference_number: "A-1" }));
    render(await MyDocumentPage(props({ documentId: DOC_ID })));
    expect(screen.getByLabelText("Title")).toHaveValue("Employment contract");
    expect(screen.getByLabelText("Reference number (optional)")).toHaveValue(
      "A-1"
    );
    expect(
      screen.getByRole("form", { name: "Archive this document" })
    ).toBeInTheDocument();
  });

  it.each<[string, Record<string, unknown>]>([
    ["of another person", { user_id: PERSON }],
    ["of another organisation", { organisation_id: PERSON }],
    ["the person may not change", { can_manage: false }],
    ["that is archived", { archived_at: "2026-01-01T00:00:00Z" }],
  ])("does not open a document %s", async (_name, overrides) => {
    found(doc({ can_manage: true, ...overrides }));
    render(await MyDocumentPage(props({ documentId: DOC_ID })));
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(screen.queryByText("Employment contract")).not.toBeInTheDocument();
  });
});

describe("staff documents (/<orgSlug>/documents)", () => {
  it("lists the people the API gives, with the search kept in the page links", async () => {
    vi.mocked(loadDocumentPeople).mockResolvedValue({
      ok: true,
      value: {
        count: 21,
        data: [
          {
            can_upload: true,
            department_id: "met",
            name: "Ana Bee",
            user_id: PERSON,
          },
        ],
        page: 1,
        size: 20,
      },
    });
    render(await StaffDocumentsPage(props({}, { q: " an " })));
    expect(loadDocumentPeople).toHaveBeenCalledWith("tok-1", GAA.id, "an", 1);
    expect(screen.getByRole("link", { name: "Ana Bee" })).toHaveAttribute(
      "href",
      `/gaa/documents/${PERSON}`
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/gaa/documents?page=2&q=an"
    );
  });

  it("shows one person's documents under their name", async () => {
    listed([doc({ can_manage: true, user_id: PERSON })], { can_upload: true });
    render(await PersonDocumentsPage(props({ userId: PERSON })));
    expect(loadDocuments).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({ userId: PERSON })
    );
    expect(
      screen.getByRole("heading", { name: "Documents of Ana Bee" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Upload a document" })
    ).toHaveAttribute("href", `/gaa/documents/${PERSON}/new`);
  });

  it("asks nothing for an address that is no person", async () => {
    render(await PersonDocumentsPage(props({ userId: "x" })));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You cannot see these documents."
    );
    expect(loadDocuments).not.toHaveBeenCalled();
  });

  it("uploads and changes for the person in the address", async () => {
    listed([], { can_upload: true });
    const { container, unmount } = render(
      await PersonUploadPage(props({ userId: PERSON }))
    );
    expect(container.querySelector('input[name="user_id"]')).toHaveValue(
      PERSON
    );
    unmount();
    found(doc({ can_manage: true, user_id: PERSON }));
    render(
      await PersonDocumentPage(props({ documentId: DOC_ID, userId: PERSON }))
    );
    expect(
      screen.getByRole("form", { name: "Correct the details" })
    ).toBeInTheDocument();
  });
});
