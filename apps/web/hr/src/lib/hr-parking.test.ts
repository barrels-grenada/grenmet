import { readFileSync } from "node:fs";
import path from "node:path";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  findParking,
  issueDecal,
  loadDepartmentParking,
  loadMyParking,
} from "@/lib/hr-parking";
import { PARKING_CONDITIONS } from "@/lib/parking-shared";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const LIST = "http://localhost:8000/api/v1/hr/parking-permits";
const PERMIT = {
  action_requested: "NEW_PERMIT",
  created_at: "2026-12-01T10:00:00Z",
  department_id: "met",
  fee_amount: "40.00",
  id: "44444444-4444-4444-8444-444444444444",
  status: "APPROVED",
  submitted_by_user_id: "22222222-2222-4222-8222-222222222222",
  updated_at: "2026-12-01T10:00:00Z",
  user_id: "22222222-2222-4222-8222-222222222222",
  vehicle_registration_no: "PA 1234",
};

const server = setupServer();
let asked: URL[] = [];

function answer(status = 200) {
  server.use(
    http.get(LIST, ({ request }) => {
      asked.push(new URL(request.url));
      return status === 200
        ? HttpResponse.json({ count: 1, data: [PERMIT], page: 1, size: 20 })
        : HttpResponse.json(
            { code: "x", detail: "No", errors: [] },
            { status }
          );
    })
  );
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  asked = [];
  vi.clearAllMocks();
});
afterAll(() => server.close());

it("reads the own applications without a department, and a department's with it", async () => {
  answer();
  expect(await loadMyParking("tok-1", 3)).toMatchObject({ ok: true });
  expect(await loadDepartmentParking("tok-1", "met", 2)).toMatchObject({
    ok: true,
  });
  expect(asked.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { page: "3", size: "20" },
    { department_id: "met", page: "2", size: "20" },
  ]);
});

it("finds one application, or says that it is not there", async () => {
  answer();
  expect(await findParking("tok-1", PERMIT.id)).toMatchObject({
    ok: true,
    value: { vehicle_registration_no: "PA 1234" },
  });
  expect(await findParking("tok-1", "other")).toEqual({
    ok: true,
    value: null,
  });
});

it("tells a refusal from a failure, and reports only the failure", async () => {
  answer(403);
  expect(await loadMyParking("tok-1", 1)).toEqual({
    ok: false,
    reason: "not-granted",
  });
  expect(reportError).not.toHaveBeenCalled();
  answer(500);
  expect(await loadMyParking("tok-1", 1)).toEqual({
    ok: false,
    reason: "unavailable",
  });
  expect(reportError).toHaveBeenCalledOnce();
});

it("records a decal and passes on why it was refused", async () => {
  const body = {
    decal_number: "D-1",
    valid_from: "2027-01-01",
    valid_to: "2027-12-31",
  };
  let sent: unknown;
  server.use(
    http.post(`${LIST}/${PERMIT.id}/issue`, async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json(
        { code: "x", detail: "Already issued", errors: [] },
        { status: 400 }
      );
    })
  );
  expect(await issueDecal("tok-1", PERMIT.id, body)).toEqual({
    message: "Already issued",
    ok: false,
    reason: "refused",
  });
  expect(sent).toEqual(body);
});

it("shows the conditions of the paper form word for word", () => {
  const form = readFileSync(
    path.resolve(
      import.meta.dirname,
      "../../../../api/fastapi/src/hr/parking/pdf.py"
    ),
    "utf8"
  );
  const [, rules = ""] = form.split("RULES = (\n");
  const [lines = ""] = rules.split("\n)\n");
  expect(lines.split("\n").map((line) => line.trim().slice(1, -2))).toEqual([
    ...PARKING_CONDITIONS,
  ]);
});
