import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  absenceWrites,
  deleteDraft,
  findAbsence,
  loadMyExchanges,
  loadStatusReports,
} from "@/lib/hr-filed-forms";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const HR = "http://localhost:8000/api/v1/hr";
const ID = "44444444-4444-4444-8444-444444444444";
const ME = "22222222-2222-4222-8222-222222222222";
const ABSENCE = {
  contact_attempted: false,
  created_at: "2026-12-15T15:00:00Z",
  department_id: "met",
  id: ID,
  reason: "TIME_OFF",
  replacement_arranged: false,
  report_date: "2026-12-15",
  status: "DRAFT",
  submitted_by_user_id: ME,
  updated_at: "2026-12-15T15:00:00Z",
  user_id: ME,
};

const server = setupServer();
let asked: string[] = [];

/** Notes what was asked, and answers it. */
const answer =
  (body: unknown, status = 200) =>
  ({ request }: { request: Request }) => {
    const url = new URL(request.url);
    asked.push(
      `${request.method} ${url.pathname.replace("/api/v1/hr", "")}${url.search}`
    );
    return status === 204
      ? new HttpResponse(null, { status })
      : HttpResponse.json(body as never, { status });
  };

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  asked = [];
});
afterAll(() => server.close());

it("lists one organisation a page at a time", async () => {
  const empty = answer({ count: 0, data: [], page: 2, size: 20 });
  server.use(
    http.get(`${HR}/shift-swaps/me`, empty),
    http.get(`${HR}/status-reports`, empty)
  );
  expect((await loadMyExchanges("tok-1", "org-1", 2)).ok).toBe(true);
  expect((await loadStatusReports("tok-1", "org-1", 2)).ok).toBe(true);
  for (const [index, path] of [
    "/shift-swaps/me",
    "/status-reports",
  ].entries()) {
    expect(asked[index]).toContain(`GET ${path}?`);
    expect(asked[index]).toContain("organisation_id=org-1");
    expect(asked[index]).toContain("page=2");
    expect(asked[index]).toContain("size=20");
  }
});

it("finds one in the person's own list only", async () => {
  server.use(
    http.get(
      `${HR}/absentee-reports`,
      answer({ count: 1, data: [ABSENCE], page: 1, size: 1000 })
    )
  );
  expect(await findAbsence("tok-1", "org-1", ID)).toMatchObject({
    ok: true,
    value: { id: ID },
  });
  expect(await findAbsence("tok-1", "org-1", ME)).toEqual({
    ok: true,
    value: null,
  });
});

it("changes and sends the form that is named", async () => {
  server.use(
    http.patch(`${HR}/absentee-reports/${ID}`, answer(ABSENCE)),
    http.post(`${HR}/absentee-reports/${ID}/submit`, answer(ABSENCE))
  );
  const writes = absenceWrites("tok-1", ID);
  const body = {
    department_id: "met",
    reason: "TIME_OFF" as const,
    report_date: "2026-12-15",
    user_id: ME,
  };
  expect((await writes.update(body)).ok).toBe(true);
  expect(
    (await writes.submit({ co_approver_user_ids: [], signature_version: ME }))
      .ok
  ).toBe(true);
  expect(asked[1]).toBe(`POST /absentee-reports/${ID}/submit`);
});

it.each([
  ["absentee", "absentee-reports"],
  ["leave", "leave-requests"],
  ["shift-exchange", "shift-swaps"],
  ["status", "status-reports"],
] as const)("deletes a draft of %s", async (kind, path) => {
  server.use(http.delete(`${HR}/${path}/${ID}`, answer(null, 204)));
  expect(await deleteDraft("tok-1", kind, ID)).toEqual({
    ok: true,
    value: null,
  });
  expect(asked).toEqual([`DELETE /${path}/${ID}`]);
});

it("says why a form cannot be deleted", async () => {
  server.use(
    http.delete(
      `${HR}/shift-swaps/${ID}`,
      answer({ code: "x", detail: "Not a draft", errors: [] }, 400)
    )
  );
  expect(await deleteDraft("tok-1", "shift-exchange", ID)).toEqual({
    message: "Not a draft",
    ok: false,
    reason: "refused",
  });
});
