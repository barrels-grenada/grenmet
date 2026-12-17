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
import { saveStaffBalance, saveStaffService } from "@/lib/hr-setup-baseline";
import {
  loadNotificationSettings,
  saveNotificationSetting,
} from "@/lib/hr-setup-notifications";
import {
  clearDepartmentRuleSet,
  loadDepartmentRuleSet,
  loadOrganisationRuleSet,
  saveDepartmentRuleSet,
  saveOrganisationRuleSet,
} from "@/lib/hr-setup-roster-rules";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const BASE = "http://localhost:8000/api/v1";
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

const RULES = {
  organisation_id: "org-1",
  department_id: null,
  source: "ORGANISATION",
};
const NOTIFICATION = {
  event_key: "leave.pending",
  label: "Leave waiting",
  description: "A leave request is waiting.",
  audience: "Approvers",
  variables: ["name"],
  email_mutable: true,
  enabled: true,
  email_enabled: true,
  recipient_roles: ["HR_ADMIN"],
  default_roles: ["HR_ADMIN"],
  title_template: "t",
  body_template: "b",
  default_title_template: "t",
  default_body_template: "b",
  params: { remind_after_days: 2 },
  customised: false,
  snoozable: true,
};
const RULE_BODY = {
  work_pattern: "ROTATION" as const,
  worker_type: "SHIFT" as const,
};

describe("roster rules", () => {
  it("reads the organisation and department rule sets with the bearer token", async () => {
    let seen: Request | undefined;
    server.use(
      http.get(
        `${BASE}/hr/rosters/organisations/org-1/rule-set`,
        ({ request }) => {
          seen = request;
          return HttpResponse.json(RULES);
        }
      ),
      http.get(`${BASE}/hr/rosters/departments/ops/rule-set`, () =>
        HttpResponse.json({
          ...RULES,
          department_id: "ops",
          source: "DEPARTMENT",
        })
      )
    );
    expect(await loadOrganisationRuleSet("tok-1", "org-1")).toMatchObject({
      ok: true,
    });
    expect(seen?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(await loadDepartmentRuleSet("tok-1", "ops")).toMatchObject({
      ok: true,
    });
  });
  it("403 is not-admin and 404 not-found (unreported); 500 is unavailable (reported)", async () => {
    const path = `${BASE}/hr/rosters/organisations/org-1/rule-set`;
    server.use(http.get(path, () => problem(403, "No")));
    expect(await loadOrganisationRuleSet("tok-1", "org-1")).toEqual({
      ok: false,
      reason: "not-admin",
    });
    server.use(http.get(path, () => problem(404, "Gone")));
    expect(await loadOrganisationRuleSet("tok-1", "org-1")).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(reportError).not.toHaveBeenCalled();
    server.use(http.get(path, () => problem(500, "Boom")));
    expect(await loadOrganisationRuleSet("tok-1", "org-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
  it("PUTs both scopes, and DELETE answers 204", async () => {
    let body: unknown;
    server.use(
      http.put(
        `${BASE}/hr/rosters/organisations/org-1/rule-set`,
        async ({ request }) => {
          body = await request.json();
          return HttpResponse.json(RULES);
        }
      ),
      http.put(`${BASE}/hr/rosters/departments/ops/rule-set`, () =>
        HttpResponse.json({ ...RULES, source: "DEPARTMENT" })
      ),
      http.delete(
        `${BASE}/hr/rosters/departments/ops/rule-set`,
        () => new HttpResponse(null, { status: 204 })
      )
    );
    expect(
      await saveOrganisationRuleSet("tok-1", "org-1", RULE_BODY)
    ).toMatchObject({
      ok: true,
    });
    expect(body).toMatchObject({ work_pattern: "ROTATION" });
    expect(
      await saveDepartmentRuleSet("tok-1", "ops", RULE_BODY)
    ).toMatchObject({
      ok: true,
    });
    expect(await clearDepartmentRuleSet("tok-1", "ops")).toEqual({
      ok: true,
      value: true,
    });
  });
  it("passes on a 403 refusal unreported and reports a 500", async () => {
    server.use(
      http.put(`${BASE}/hr/rosters/organisations/org-1/rule-set`, () =>
        problem(403, "Insufficient permission")
      ),
      http.delete(`${BASE}/hr/rosters/departments/ops/rule-set`, () =>
        problem(500, "Boom")
      )
    );
    expect(await saveOrganisationRuleSet("tok-1", "org-1", RULE_BODY)).toEqual({
      ok: false,
      reason: "refused",
      message: "Insufficient permission",
    });
    expect(reportError).not.toHaveBeenCalled();
    expect(await clearDepartmentRuleSet("tok-1", "ops")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
  it("is invalid before any call when a value is out of range", async () => {
    expect(
      await saveOrganisationRuleSet("tok-1", "org-1", {
        ...RULE_BODY,
        weekday_first_hours: 99,
      })
    ).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("notifications", () => {
  it("lists the organisation's settings with organisation_id", async () => {
    let seen: Request | undefined;
    server.use(
      http.get(`${BASE}/notifications/settings`, ({ request }) => {
        seen = request;
        return HttpResponse.json({
          organisation_id: "org-1",
          allowed_domains: [],
          events: [NOTIFICATION],
          unreachable: [],
        });
      })
    );
    const load = await loadNotificationSettings("tok-1", "org-1");
    expect(load).toMatchObject({ ok: true });
    expect(new URL(seen?.url ?? "").searchParams.get("organisation_id")).toBe(
      "org-1"
    );
  });
  it("403 is not-admin; 500 is unavailable and reported", async () => {
    server.use(
      http.get(`${BASE}/notifications/settings`, () => problem(403, "No"))
    );
    expect(await loadNotificationSettings("tok-1", "org-1")).toEqual({
      ok: false,
      reason: "not-admin",
    });
    expect(reportError).not.toHaveBeenCalled();
    server.use(
      http.get(`${BASE}/notifications/settings`, () => problem(500, "Boom"))
    );
    expect(await loadNotificationSettings("tok-1", "org-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
  const fields = {
    body: "b",
    emailEnabled: true,
    enabled: true,
    params: { remind_after_days: 3 },
    recipientRoles: ["HR_ADMIN"],
    title: "t",
  };
  it("PUTs the event with the organisation in the query", async () => {
    let seen: Request | undefined;
    let body: unknown;
    server.use(
      http.put(
        `${BASE}/notifications/settings/leave.pending`,
        async ({ request }) => {
          seen = request.clone();
          body = await request.json();
          return HttpResponse.json(NOTIFICATION);
        }
      )
    );
    expect(
      await saveNotificationSetting("tok-1", "org-1", "leave.pending", fields)
    ).toMatchObject({ ok: true });
    expect(new URL(seen?.url ?? "").searchParams.get("organisation_id")).toBe(
      "org-1"
    );
    expect(body).toMatchObject({
      enabled: true,
      params: { remind_after_days: 3 },
      recipient_roles: ["HR_ADMIN"],
    });
  });
  it("passes on a 400 reason and reports a 500", async () => {
    server.use(
      http.put(`${BASE}/notifications/settings/leave.pending`, () =>
        problem(400, "Unknown recipient role")
      )
    );
    expect(
      await saveNotificationSetting("tok-1", "org-1", "leave.pending", fields)
    ).toEqual({
      ok: false,
      reason: "refused",
      message: "Unknown recipient role",
    });
    server.use(
      http.put(`${BASE}/notifications/settings/leave.pending`, () =>
        problem(500, "Boom")
      )
    );
    expect(
      (await saveNotificationSetting("tok-1", "org-1", "leave.pending", fields))
        .ok
    ).toBe(false);
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("staff baseline", () => {
  const person = {
    user_id: "u-1",
    department_id: "ops",
    grade_id: "g-1",
    supervisor_id: null,
    mailbox_ready: true,
  } as never;
  const service = {
    continuousServiceDate: null,
    employeeNumber: "E1",
    employmentType: "FULL_TIME" as const,
    probationCompletedDate: null,
    probationEndDate: "2020-07-15",
    serviceDetailsSource: null,
    startDate: "2020-01-15",
  };
  it("PUTs the person's own department and grade with the organisation id", async () => {
    let body: unknown;
    server.use(
      http.put(`${BASE}/hr/setup/staff/u-1`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ message: "ok" });
      })
    );
    expect(
      await saveStaffService("tok-1", "org-1", person, service)
    ).toMatchObject({
      ok: true,
    });
    expect(body).toMatchObject({
      organisation_id: "org-1",
      department_id: "ops",
      grade_id: "g-1",
      start_date: "2020-01-15",
      probation_end_date: "2020-07-15",
    });
  });
  it("shows a 409 reason and reports a 500", async () => {
    server.use(
      http.put(`${BASE}/hr/setup/staff/u-1`, () => problem(409, "Clash"))
    );
    expect(await saveStaffService("tok-1", "org-1", person, service)).toEqual({
      ok: false,
      reason: "refused",
      message: "Clash",
    });
    server.use(
      http.put(`${BASE}/hr/setup/staff/u-1`, () => problem(500, "Boom"))
    );
    expect(await saveStaffService("tok-1", "org-1", person, service)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
  it("POSTs a balance, and is invalid for a too-short reason", async () => {
    let body: unknown;
    server.use(
      http.post(`${BASE}/hr/setup/staff/u-1/balance`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ message: "ok" });
      })
    );
    expect(
      await saveStaffBalance("tok-1", "u-1", {
        balance: 12.5,
        leaveType: "VACATION",
        reason: "Opening balance",
      })
    ).toMatchObject({ ok: true });
    expect(body).toEqual({
      leave_type: "VACATION",
      balance: 12.5,
      reason: "Opening balance",
    });
    expect(
      await saveStaffBalance("tok-1", "u-1", {
        balance: 1,
        leaveType: "VACATION",
        reason: "x",
      })
    ).toEqual({ ok: false, reason: "invalid" });
  });
  it("shows a 403 refusal", async () => {
    server.use(
      http.post(`${BASE}/hr/setup/staff/u-1/balance`, () => problem(403, "No"))
    );
    expect(
      await saveStaffBalance("tok-1", "u-1", {
        balance: 1,
        leaveType: "VACATION",
        reason: "Opening balance",
      })
    ).toEqual({ ok: false, reason: "refused", message: "No" });
  });
});
