import { beforeEach, expect, it, vi } from "vitest";
import { UPLOAD_FILE_LIMIT_BYTES } from "@/lib/body-limit";
import {
  archiveDocument,
  loadDocument,
  updateDocument,
  uploadDocument,
} from "@/lib/hr-documents";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import {
  archiveDocumentAction,
  updateDocumentAction,
  uploadDocumentAction,
} from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "a" }),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`to ${to}`);
  }),
}));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async (_token: string, slug: string) =>
    slug === "gaa"
      ? { organisation: { id: "org-1", slug: "gaa" }, state: "granted" }
      : { state: "not-granted" }
  ),
}));
vi.mock("@/lib/hr-documents", () => ({
  archiveDocument: vi.fn(),
  loadDocument: vi.fn(),
  updateDocument: vi.fn(),
  uploadDocument: vi.fn(),
}));

const DOC = "44444444-4444-4444-8444-444444444444";
const OTHER = "33333333-3333-4333-8333-333333333333";
const FILE = new File(["%PDF-1.7"], "licence.pdf", { type: "application/pdf" });

function form(values: Record<string, File | string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    category: "LICENCE",
    confirmed: "on",
    description: "",
    document_id: DOC,
    expiry_date: "2027-12-31",
    file: FILE,
    issued_date: "2026-01-01",
    issuing_authority: "",
    org_slug: "gaa",
    page_account: "me",
    reference_number: "",
    title: " Licence ",
    user_id: "",
    ...values,
  })) {
    data.set(key, value);
  }
  return data;
}

const upload = (data: FormData) => uploadDocumentAction(SETUP_FORM_IDLE, data);
const update = (data: FormData) => updateDocumentAction(SETUP_FORM_IDLE, data);
const archive = (data: FormData) =>
  archiveDocumentAction(SETUP_FORM_IDLE, data);

function documentOf(userId: string, organisationId = "org-1") {
  vi.mocked(loadDocument).mockResolvedValue({
    ok: true,
    value: { organisation_id: organisationId, user_id: userId } as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  documentOf("me");
  const saved = { ok: true, value: {} as never } as const;
  vi.mocked(archiveDocument).mockResolvedValue(saved);
  vi.mocked(updateDocument).mockResolvedValue(saved);
  vi.mocked(uploadDocument).mockResolvedValue(saved);
});

it("uploads an own document and opens the list", async () => {
  await expect(upload(form())).rejects.toThrow(
    "to /gaa/me/documents?done=uploaded"
  );
  const sent = vi.mocked(uploadDocument).mock.calls[0]?.[1];
  expect(Object.fromEntries(sent ?? [])).toEqual({
    category: "LICENCE",
    expiry_date: "2027-12-31",
    file: FILE,
    issued_date: "2026-01-01",
    organisation_id: "org-1",
    title: "Licence",
    user_id: "me",
  });
});

it("uploads for somebody else and goes back to their list", async () => {
  await expect(upload(form({ user_id: OTHER }))).rejects.toThrow(
    `to /gaa/documents/${OTHER}?done=uploaded`
  );
  expect(vi.mocked(uploadDocument).mock.calls[0]?.[1].get("user_id")).toBe(
    OTHER
  );
});

it.each<[string, Record<string, File | string>, string]>([
  ["no file", { file: new File([], "") }, "Choose the file"],
  [
    "a file that is too large",
    { file: new File([new Uint8Array(UPLOAD_FILE_LIMIT_BYTES + 1)], "a.pdf") },
    "larger than 8 MB",
  ],
  ["an unknown kind", { category: "MEDICAL" }, "what kind of document"],
  ["no title", { title: " " }, "Give the document a title"],
  ["a day that is not one", { issued_date: "2026-02-30" }, "Check the dates"],
  ["dates the wrong way", { expiry_date: "2025-01-01" }, "expires before"],
  ["a long title", { title: "a".repeat(256) }, "too long"],
  ["a person that is no id", { user_id: "../x" }, "cannot change documents"],
  ["another organisation", { org_slug: "other" }, "cannot change documents"],
  ["another account", { page_account: "you" }, "Not done"],
])(
  "does not upload with %s and keeps what was typed",
  async (_name, values, message) => {
    const data = form(values);
    const state = await upload(data);
    expect(state.status).toBe("error");
    expect(state.message).toContain(message);
    expect(state.values?.category).toBe(data.get("category"));
    expect(uploadDocument).not.toHaveBeenCalled();
  }
);

it("does not ask to try again blindly when the answer never came", async () => {
  vi.mocked(uploadDocument).mockResolvedValue({
    ok: false,
    reason: "unavailable",
  });
  expect((await upload(form())).message).toContain(
    "Look for it in the list before you try again"
  );
});

it("shows the API's own reason", async () => {
  vi.mocked(uploadDocument).mockResolvedValue({
    message: "The file is not a PDF.",
    ok: false,
    reason: "refused",
  });
  expect((await upload(form())).message).toBe("The file is not a PDF.");
});

it("saves corrected details and clears the ones left empty", async () => {
  await expect(update(form({ expiry_date: "" }))).rejects.toThrow(
    "to /gaa/me/documents?done=saved"
  );
  expect(updateDocument).toHaveBeenCalledWith("tok-1", DOC, {
    description: null,
    expiry_date: null,
    issued_date: "2026-01-01",
    issuing_authority: null,
    reference_number: null,
    title: "Licence",
  });
});

it("archives only after the tick", async () => {
  expect((await archive(form({ confirmed: "" }))).message).toBe(
    "Tick the box first."
  );
  expect(archiveDocument).not.toHaveBeenCalled();
  await expect(archive(form())).rejects.toThrow(
    "to /gaa/me/documents?done=archived"
  );
  expect(archiveDocument).toHaveBeenCalledWith("tok-1", DOC);
});

it.each([
  ["of another person", () => documentOf(OTHER)],
  ["of another organisation", () => documentOf("me", "org-2")],
  [
    "that may not be read",
    () =>
      vi
        .mocked(loadDocument)
        .mockResolvedValue({ ok: false, reason: "not-granted" }),
  ],
])("changes no document %s", async (_name, given) => {
  given();
  for (const change of [update, archive]) {
    expect((await change(form())).message).toBe(
      "This document is not in this list any more."
    );
  }
  expect(updateDocument).not.toHaveBeenCalled();
  expect(archiveDocument).not.toHaveBeenCalled();
});
