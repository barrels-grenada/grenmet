// @vitest-environment node
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  archiveDocument,
  findDocumentPerson,
  loadDocuments,
  updateDocument,
  uploadDocument,
} from "@/lib/hr-documents";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const API = "http://localhost:8000/api/v1/hr";
const ORG = "11111111-1111-4111-8111-111111111111";
const DOC = "44444444-4444-4444-8444-444444444444";
const PERSON = "33333333-3333-4333-8333-333333333333";
const DOCUMENT = {
  category: "LICENCE",
  content_type: "application/pdf",
  created_at: "2026-12-30T12:00:00Z",
  id: DOC,
  organisation_id: ORG,
  original_filename: "licence.pdf",
  sensitivity: "STANDARD",
  size_bytes: 1000,
  title: "Licence",
  updated_at: "2026-12-30T12:00:00Z",
  user_id: PERSON,
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

const QUERY = { archived: false, organisationId: ORG, page: 2 };

it("asks for one page of one organisation with the person's token", async () => {
  let seen: Request | undefined;
  server.use(
    http.get(`${API}/documents`, ({ request }) => {
      seen = request;
      return HttpResponse.json({ count: 0, data: [], page: 2, size: 20 });
    })
  );
  const load = await loadDocuments("tok-1", {
    ...QUERY,
    category: "LICENCE",
    userId: PERSON,
  });
  expect(load.ok).toBe(true);
  expect(seen?.headers.get("authorization")).toBe("Bearer tok-1");
  const query = new URL(seen?.url ?? "").searchParams;
  expect(Object.fromEntries(query)).toEqual({
    category: "LICENCE",
    include_archived: "false",
    organisation_id: ORG,
    page: "2",
    size: "20",
    user_id: PERSON,
  });
});

it.each([
  [403, "not-granted", 0],
  [500, "unavailable", 1],
])("maps %i to %s, never to an empty list", async (status, reason, reports) => {
  server.use(
    http.get(`${API}/documents`, () =>
      HttpResponse.json({ code: "x", detail: "No", errors: [] }, { status })
    )
  );
  expect(await loadDocuments("tok-1", QUERY)).toEqual({ ok: false, reason });
  expect(reportError).toHaveBeenCalledTimes(reports);
});

it("sends a file with its fields", async () => {
  let body = "";
  server.use(
    http.post(`${API}/documents`, async ({ request }) => {
      body = await request.text();
      return HttpResponse.json(DOCUMENT, { status: 201 });
    })
  );
  const form = new FormData();
  form.set("title", "Licence");
  form.set("file", new File(["%PDF-1.7"], "licence.pdf"));
  expect((await uploadDocument("tok-1", form)).ok).toBe(true);
  expect(body).toContain('name="title"');
  expect(body).toContain('filename="licence.pdf"');
});

it("corrects and archives a document by its id", async () => {
  const seen: string[] = [];
  server.use(
    http.patch(`${API}/documents/${DOC}`, async ({ request }) => {
      seen.push(JSON.stringify(await request.json()));
      return HttpResponse.json(DOCUMENT);
    }),
    http.post(`${API}/documents/${DOC}/archive`, () => {
      seen.push("archive");
      return HttpResponse.json(DOCUMENT);
    })
  );
  await updateDocument("tok-1", DOC, { title: "Licence" });
  await archiveDocument("tok-1", DOC);
  expect(seen).toEqual(['{"title":"Licence"}', "archive"]);
});

it("finds the name of a person, and nobody for one who has left", async () => {
  server.use(
    http.get(`${API}/document-employees`, () =>
      HttpResponse.json({
        count: 1,
        data: [
          {
            can_upload: true,
            department_id: "met",
            name: "Ana Bee",
            user_id: PERSON,
          },
        ],
        page: 1,
        size: 1000,
      })
    )
  );
  expect(await findDocumentPerson("tok-1", ORG, PERSON)).toBe("Ana Bee");
  expect(await findDocumentPerson("tok-1", ORG, DOC)).toBeNull();
});
