import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { loadWaitingPunches } from "@/lib/hr-punch-approvals";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_PENDING =
  "http://localhost:8000/api/v1/hr/attendance/clock-punches/pending";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const punch = (index: number, organisation_id: string) => ({
  department_id: "ops",
  employee_name: "Test Person",
  id: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
  kind: "ARRIVE",
  organisation_id,
  punched_at: "2026-12-10T10:00:00Z",
  roster_assignment_id: "44444444-4444-4444-8444-444444444444",
  shift_code: "M",
  shift_date: "2026-12-10",
  site_name: "Main gate",
  status: "PENDING",
  user_id: "22222222-2222-4222-8222-222222222222",
});

it("reads every page, shows this organisation's punches and only counts the rest", async () => {
  const all = [
    ...Array.from({ length: 200 }, (_, index) => punch(index, "org-1")),
    punch(200, "org-2"),
    punch(201, "org-1"),
  ];
  server.use(
    http.get(URL_PENDING, ({ request }) => {
      const offset = Number(new URL(request.url).searchParams.get("offset"));
      return HttpResponse.json({
        count: all.length,
        data: all.slice(offset, offset + 200),
      });
    })
  );
  const load = await loadWaitingPunches("tok-1", "org-1");
  expect(load.ok && load.value.punches).toHaveLength(201);
  expect(load.ok && load.value.elsewhere).toBe(1);
});
