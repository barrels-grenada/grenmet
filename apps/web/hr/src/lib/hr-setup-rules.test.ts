import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { saveGrade } from "@/lib/hr-setup-grades";
import {
  createHoliday,
  loadHolidays,
  updateHoliday,
} from "@/lib/hr-setup-holidays";
import {
  createShiftType,
  loadShiftTypes,
  updateShiftType,
} from "@/lib/hr-setup-shifts";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const API = "http://localhost:8000/api/v1/hr";
const url = (...parts: string[]) => [API, ...parts].join("/");
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number, detail: string) {
  return HttpResponse.json({ detail, code: "x", errors: [] }, { status });
}

const GRADE = {
  id: "g-1",
  department_id: "dep-1",
  code: "AO1",
  label: "Officer",
  rank: 2,
  establishment_band: null,
  is_active: true,
};
const SHIFT = {
  code: "D1",
  label: "Day",
  category: "WORK",
  start_time: "06:00",
  end_time: "14:00",
  ends_next_day: false,
  break_minutes: 30,
  counts_as_work_hours: true,
  needs_reason: false,
  needs_approval: false,
  is_active: true,
};
const HOLIDAY = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Carnival",
  holiday_date: "2027-08-09",
  is_recurring: true,
  country_code: "GD",
  source: null,
  needs_verification: false,
  created_by_user_id: "22222222-2222-4222-8222-222222222222",
  created_at: "2026-12-01T00:00:00Z",
};

describe("saveGrade", () => {
  const fields = {
    band: "",
    code: "AO1",
    departmentId: "dep-1",
    isActive: true,
    label: "Officer",
    rank: 2,
  };
  it("PUTs the grade under its id with the bearer token", async () => {
    let seen: Request | undefined;
    let body: unknown;
    server.use(
      http.put(url("setup/grades/g-1"), async ({ request }) => {
        seen = request.clone();
        body = await request.json();
        return HttpResponse.json(GRADE);
      })
    );
    const outcome = await saveGrade("tok-1", "g-1", fields);
    expect(outcome).toMatchObject({ ok: true });
    expect(seen?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(body).toMatchObject({
      department_id: "dep-1",
      code: "AO1",
      rank: 2,
    });
  });
  it("passes on a 409 reason without reporting; reports a 500", async () => {
    server.use(
      http.put(url("setup/grades/g-1"), () =>
        problem(409, "Grade code already exists")
      )
    );
    expect(await saveGrade("tok-1", "g-1", fields)).toEqual({
      ok: false,
      reason: "refused",
      message: "Grade code already exists",
    });
    expect(reportError).not.toHaveBeenCalled();
    server.use(http.put(url("setup/grades/g-1"), () => problem(500, "Boom")));
    expect(await saveGrade("tok-1", "g-1", fields)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
  it("is invalid before any call when the code is malformed", async () => {
    expect(await saveGrade("tok-1", "g-1", { ...fields, code: "a b" })).toEqual(
      {
        ok: false,
        reason: "invalid",
      }
    );
  });
});

describe("shift types", () => {
  it("lists with inactive included", async () => {
    let seen: Request | undefined;
    server.use(
      http.get(url("rosters/shifts"), ({ request }) => {
        seen = request;
        return HttpResponse.json({ data: [SHIFT], count: 1 });
      })
    );
    expect(await loadShiftTypes("tok-1")).toMatchObject({ ok: true });
    expect(new URL(seen?.url ?? "").searchParams.get("include_inactive")).toBe(
      "true"
    );
  });
  it("403 is not-admin (unreported); 500 is unavailable (reported)", async () => {
    server.use(http.get(url("rosters/shifts"), () => problem(403, "No")));
    expect(await loadShiftTypes("tok-1")).toEqual({
      ok: false,
      reason: "not-admin",
    });
    expect(reportError).not.toHaveBeenCalled();
    server.use(http.get(url("rosters/shifts"), () => problem(500, "Boom")));
    expect(await loadShiftTypes("tok-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
  const fields = {
    breakMinutes: 30,
    category: "WORK" as const,
    endTime: "14:00",
    endsNextDay: false,
    isActive: true,
    label: "Day",
    startTime: "06:00",
  };
  it("POSTs to add and PATCHes the code in the path to change", async () => {
    let created: unknown;
    let patched: unknown;
    server.use(
      http.post(url("rosters/shifts"), async ({ request }) => {
        created = await request.json();
        return HttpResponse.json(SHIFT, { status: 201 });
      }),
      http.patch(url("rosters/shifts/D1"), async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json(SHIFT);
      })
    );
    expect(await createShiftType("tok-1", "D1", fields)).toMatchObject({
      ok: true,
    });
    expect(created).toMatchObject({
      code: "D1",
      category: "WORK",
      break_minutes: 30,
    });
    expect(await updateShiftType("tok-1", "D1", fields)).toMatchObject({
      ok: true,
    });
    expect(patched).toMatchObject({ is_active: true });
    expect(patched).not.toHaveProperty("code");
    // Unchanged category: no flags sent, so saved overrides stay.
    expect(patched).not.toHaveProperty("counts_as_work_hours");
  });
  it("re-derives the category flags when an edit changes the category", async () => {
    const bodies: Record<string, unknown>[] = [];
    server.use(
      http.patch(url("rosters/shifts/D1"), async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(SHIFT);
      })
    );
    const leave = { ...fields, category: "LEAVE" as const };
    await updateShiftType("tok-1", "D1", {
      ...leave,
      previousCategory: "WORK",
    });
    expect(bodies[0]).toMatchObject({
      category: "LEAVE",
      counts_as_work_hours: false,
      needs_reason: true,
      needs_approval: true,
    });
    await updateShiftType("tok-1", "D1", {
      ...fields,
      previousCategory: "OFF",
    });
    expect(bodies[1]).toMatchObject({
      category: "WORK",
      counts_as_work_hours: true,
      needs_reason: false,
      needs_approval: false,
    });
  });
  it("shows a 400 refusal and reports a 500", async () => {
    server.use(
      http.post(url("rosters/shifts"), () =>
        problem(400, "Shift code already exists")
      )
    );
    expect(await createShiftType("tok-1", "D1", fields)).toMatchObject({
      reason: "refused",
      message: "Shift code already exists",
    });
    server.use(
      http.patch(url("rosters/shifts/D1"), () => problem(500, "Boom"))
    );
    expect(await updateShiftType("tok-1", "D1", fields)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("holidays", () => {
  it("lists one year", async () => {
    let seen: Request | undefined;
    server.use(
      http.get(url("rosters/public-holidays"), ({ request }) => {
        seen = request;
        return HttpResponse.json({ data: [HOLIDAY], count: 1 });
      })
    );
    expect(await loadHolidays("tok-1", 2027)).toMatchObject({ ok: true });
    expect(new URL(seen?.url ?? "").searchParams.get("year")).toBe("2027");
  });
  it("403 is not-admin; 500 is unavailable and reported", async () => {
    server.use(
      http.get(url("rosters/public-holidays"), () => problem(403, "No"))
    );
    expect(await loadHolidays("tok-1", 2027)).toEqual({
      ok: false,
      reason: "not-admin",
    });
    server.use(
      http.get(url("rosters/public-holidays"), () => problem(500, "Boom"))
    );
    expect(await loadHolidays("tok-1", 2027)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
  const fields = {
    date: "2027-08-09",
    isRecurring: true,
    name: "Carnival",
    needsVerification: false,
  };
  it("POSTs to add and PUTs by id to edit", async () => {
    let created: unknown;
    server.use(
      http.post(url("rosters/public-holidays"), async ({ request }) => {
        created = await request.json();
        return HttpResponse.json(HOLIDAY, { status: 201 });
      }),
      http.put(url("rosters/public-holidays", HOLIDAY.id), () =>
        HttpResponse.json(HOLIDAY)
      )
    );
    expect(await createHoliday("tok-1", fields)).toMatchObject({ ok: true });
    expect(created).toMatchObject({
      holiday_date: "2027-08-09",
      name: "Carnival",
    });
    expect(await updateHoliday("tok-1", HOLIDAY.id, fields)).toMatchObject({
      ok: true,
    });
  });
  it("sends the existing source on an edit so the API keeps it", async () => {
    let put: unknown;
    server.use(
      http.put(
        url("rosters/public-holidays", HOLIDAY.id),
        async ({ request }) => {
          put = await request.json();
          return HttpResponse.json(HOLIDAY);
        }
      )
    );
    await updateHoliday("tok-1", HOLIDAY.id, {
      ...fields,
      source: "provisional - verify with GAA HR",
    });
    expect(put).toMatchObject({ source: "provisional - verify with GAA HR" });
  });
  it("shows a duplicate-date refusal without reporting", async () => {
    server.use(
      http.post(url("rosters/public-holidays"), () =>
        problem(400, "A holiday already exists on this date")
      )
    );
    expect(await createHoliday("tok-1", fields)).toMatchObject({
      reason: "refused",
      message: "A holiday already exists on this date",
    });
    expect(reportError).not.toHaveBeenCalled();
  });
});
