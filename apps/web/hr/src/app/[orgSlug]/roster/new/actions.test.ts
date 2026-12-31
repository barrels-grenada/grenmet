// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadRosterDepartments, loadRosterPeriods } from "@/lib/hr-roster";
import {
  checkRosterFile,
  createRosterMonth,
  importRosterFile,
} from "@/lib/hr-roster-new";
import type { RosterImportState } from "@/lib/roster-month";
import { createRosterMonthAction, importRosterAction } from "./actions";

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
vi.mock("@/lib/hr-roster", () => ({
  loadRosterDepartments: vi.fn(),
  loadRosterPeriods: vi.fn(),
}));
vi.mock("@/lib/hr-roster-new", () => ({
  checkRosterFile: vi.fn(),
  createRosterMonth: vi.fn(),
  importRosterFile: vi.fn(),
}));

const IDLE: RosterImportState = { message: "", status: "idle" };
const CSV = "name,1\nA Person,M";
const PREVIEW = {
  can_import: true,
  errors: [],
  matched_people: 1,
  total_assignments: 1,
  total_people: 1,
  unmatched_names: [],
};
const RESULT = {
  published: false,
  roster_period_id: "p-1",
  rule_warning_count: 0,
  total_assignments: 1,
};

function fields(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    department_id: "ops",
    month: "2027-01",
    org_slug: "gaa",
    page_account: "me",
    ...values,
  })) {
    data.set(key, value);
  }
  return data;
}

function send(
  values: Record<string, string> = {},
  previous: RosterImportState = IDLE,
  file: File | null = new File([CSV], "jan.csv")
) {
  const data = fields({ intent: "import", ...values });
  if (file) {
    data.set("file", file);
  }
  return importRosterAction(previous, data);
}

function periods(callerActions: string[], list: unknown[] = []) {
  vi.mocked(loadRosterPeriods).mockResolvedValue({
    ok: true,
    value: { callerActions, periods: list },
  } as never);
}

beforeEach(() => {
  vi.mocked(loadRosterDepartments)
    .mockReset()
    .mockResolvedValue({ ok: true, value: [{ id: "ops" }] } as never);
  vi.mocked(loadRosterPeriods).mockReset();
  periods(["edit"]);
  vi.mocked(checkRosterFile)
    .mockReset()
    .mockResolvedValue({ ok: true, value: PREVIEW } as never);
  vi.mocked(createRosterMonth)
    .mockReset()
    .mockResolvedValue({ ok: true, value: { id: "p-1" } } as never);
  vi.mocked(importRosterFile)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: { result: RESULT, rules: [] },
    } as never);
});

describe("starting an empty roster", () => {
  it("starts the whole month and opens it", async () => {
    await expect(createRosterMonthAction(IDLE, fields())).rejects.toThrow(
      "to /gaa/roster?department=ops&done=created&period=p-1"
    );
    expect(createRosterMonth).toHaveBeenCalledWith(
      "tok-1",
      "ops",
      expect.objectContaining({ end: "2027-01-31", start: "2027-01-01" })
    );
  });

  it("does not start a second roster over the same days", async () => {
    periods(
      ["edit"],
      [{ period_end: "2027-01-03", period_start: "2026-12-28" }]
    );
    const state = await createRosterMonthAction(IDLE, fields());
    expect(state.message).toContain("already a roster with days in January");
    expect(createRosterMonth).not.toHaveBeenCalled();
  });

  it("refuses another organisation, department, month and a viewer", async () => {
    for (const [key, value] of [
      ["org_slug", "other"],
      ["department_id", "elsewhere"],
      ["month", "2027-13"],
      ["page_account", "somebody-else"],
    ] as const) {
      expect(
        (await createRosterMonthAction(IDLE, fields({ [key]: value }))).status
      ).toBe("error");
    }
    periods(["publish"]);
    expect((await createRosterMonthAction(IDLE, fields())).status).toBe(
      "error"
    );
    expect(createRosterMonth).not.toHaveBeenCalled();
  });
});

describe("importing a file", () => {
  it("only looks at the file when it is checked", async () => {
    const state = await send({ intent: "check", publish: "on" });
    expect(state).toMatchObject({
      month: "2027-01",
      preview: PREVIEW,
      publish: true,
      status: "idle",
    });
    expect(checkRosterFile).toHaveBeenCalledWith("tok-1", {
      csv_text: CSV,
      department_id: "ops",
      file_name: "jan.csv",
      period_end: "2027-01-31",
      period_start: "2027-01-01",
      publish: true,
    });
    expect(importRosterFile).not.toHaveBeenCalled();
  });

  it("says that a file with unknown names cannot be imported yet", async () => {
    vi.mocked(checkRosterFile).mockResolvedValue({
      ok: true,
      value: { ...PREVIEW, can_import: false, unmatched_names: ["Nobody"] },
    } as never);
    expect((await send({ intent: "check" })).message).toContain(
      "cannot be imported yet"
    );
  });

  it.each([
    [{}, RESULT, "imported"],
    [{ publish: "on" }, { ...RESULT, published: true }, "published"],
    [{ publish: "on" }, { ...RESULT, rule_warning_count: 2 }, "held"],
  ])("opens the roster after %j", async (values, result, done) => {
    vi.mocked(importRosterFile).mockResolvedValue({
      ok: true,
      value: { result, rules: [] },
    } as never);
    await expect(send(values)).rejects.toThrow(
      `to /gaa/roster?department=ops&done=${done}&period=p-1`
    );
  });

  it("asks for a reason when a published roster breaks rules, then sends it", async () => {
    vi.mocked(importRosterFile).mockResolvedValueOnce({
      ok: true,
      value: { result: null, rules: ["Too many shifts"] },
    } as never);
    const held = await send({}, { ...IDLE, preview: PREVIEW });
    expect(held).toMatchObject({
      preview: PREVIEW,
      rules: ["Too many shifts"],
      status: "error",
    });
    const short = await send({ rule_reason: "x" }, held);
    expect(short.rules).toEqual(["Too many shifts"]);
    expect(importRosterFile).toHaveBeenCalledTimes(1);
    await expect(
      send({ rule_reason: "Storm cover, agreed" }, held)
    ).rejects.toThrow("done=imported");
    expect(vi.mocked(importRosterFile).mock.calls[1]?.[1]).toMatchObject({
      rule_override_reason: "Storm cover, agreed",
    });
  });

  it("refuses no file and a file over 1 MB", async () => {
    const big = new File([new Uint8Array(1024 * 1024 + 1)], "jan.csv");
    expect((await send({}, IDLE, null)).message).toContain("Choose the roster");
    expect((await send({}, IDLE, big)).message).toContain("larger than 1 MB");
    expect(importRosterFile).not.toHaveBeenCalled();
  });

  it("says the result is unknown when no answer came", async () => {
    vi.mocked(importRosterFile).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect((await send()).message).toContain("Look at the roster before");
  });
});
