import { switchedOn } from "@barrelsgd/auth/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import {
  confirmJobRoles,
  jobRolesOffered,
  loadJobRoles,
  saveJobRoles,
} from "./hr-job-roles";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/hr-access", () => ({ loadMyPermissionKeys: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  switchedOn: vi.fn(),
}));

const ROLE = "66666666-6666-4666-8666-666666666666";
const USER = "44444444-4444-4444-8444-444444444444";
const request = vi.fn();

function reply(status: number, body: unknown) {
  request.mockImplementation(async () => Response.json(body, { status }));
}

function sent(): { body: unknown; method: string; url: string } {
  const [input, init] = request.mock.calls[0] as [
    string | URL | Request,
    RequestInit | undefined,
  ];
  return {
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
    method: init?.method ?? "GET",
    url: input instanceof Request ? input.url : String(input),
  };
}

beforeEach(() => {
  request.mockReset();
  vi.stubGlobal("fetch", request);
  vi.mocked(switchedOn).mockReset();
  vi.mocked(loadMyPermissionKeys).mockReset();
});

describe("jobRolesOffered", () => {
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])("switch %s, superuser %s: %s", async (on, superuser, offered) => {
    vi.mocked(switchedOn).mockResolvedValue(new Set(on ? ["job-roles"] : []));
    vi.mocked(loadMyPermissionKeys).mockResolvedValue({
      keys: new Set(),
      ok: true,
      superuser,
    });
    await expect(jobRolesOffered(`${on}-${superuser}`)).resolves.toBe(offered);
  });
});

describe("reads and writes", () => {
  it("reads the lists of the named organisation", async () => {
    reply(200, {
      choices: [],
      jobs: [],
      membership_choices: [],
      starter_department_ids: [],
    });
    await expect(loadJobRoles("tok", "org-1")).resolves.toMatchObject({
      ok: true,
    });
    expect(sent().url).toContain(
      "/api/v1/hr/setup/job-roles?organisation_id=org-1"
    );
  });

  it("sends one job's list", async () => {
    reply(200, { message: "Saved." });
    const input = {
      includes_grade_ids: [],
      membership_role_keys: [],
      revision: "r1",
      roles: [{ ask_first: true, role_id: ROLE }],
    };
    await expect(saveJobRoles("tok", "A B", input)).resolves.toEqual({
      ok: true,
      value: { message: "Saved." },
    });
    expect(sent()).toMatchObject({ body: input, method: "PUT" });
    expect(sent().url).toContain("/hr/setup/job-roles/A%20B");
  });

  it.each([
    [403, { code: "step_up_required", detail: "Code" }, "step-up"],
    [403, { detail: "No" }, "refused"],
    [409, { detail: "Changed" }, "stale"],
    [500, { detail: "Down" }, "unavailable"],
  ])("tells a %i apart (%o)", async (status, body, reason) => {
    reply(status, body);
    await expect(
      confirmJobRoles("tok", USER, {
        add_role_ids: [ROLE],
        grade_id: "A",
        remove_assignment_ids: [],
        revision: "r1",
      })
    ).resolves.toMatchObject({ ok: false, reason });
  });

  it("sends nothing that the API cannot read", async () => {
    await expect(
      confirmJobRoles("tok", USER, {
        add_role_ids: ["not-an-id"],
        grade_id: "A",
        remove_assignment_ids: [],
        revision: "r1",
      })
    ).resolves.toEqual({ ok: false, reason: "invalid" });
    expect(request).not.toHaveBeenCalled();
  });
});
