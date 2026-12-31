import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadRosterDepartments } from "@/lib/hr-roster";
import {
  addTerminalUser,
  importTerminalPunches,
  loadTerminalMembers,
  loadTerminalUsers,
  removeTerminalUser,
  reprocessTerminalPunches,
} from "@/lib/hr-terminal";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import {
  decideAgainAction,
  importPunchesAction,
  linkDeviceAction,
  removeLinkAction,
} from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-roster", () => ({ loadRosterDepartments: vi.fn() }));
vi.mock("@/lib/hr-terminal", () => ({
  addTerminalUser: vi.fn(),
  importTerminalPunches: vi.fn(),
  loadTerminalMembers: vi.fn(),
  loadTerminalUsers: vi.fn(),
  removeTerminalUser: vi.fn(),
  reprocessTerminalPunches: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const USER = "33333333-3333-4333-8333-333333333333";
const LINK = "44444444-4444-4444-8444-444444444444";
const IDLE = { status: "idle" as const, message: "" };

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(loadRosterDepartments)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: [
        { id: "ops", name: "Ops", code: "gaa-ops", organisation_id: "org-1" },
      ],
    });
  for (const fn of [
    addTerminalUser,
    importTerminalPunches,
    loadTerminalMembers,
    loadTerminalUsers,
    removeTerminalUser,
    reprocessTerminalPunches,
  ]) {
    vi.mocked(fn).mockReset();
  }
});

describe("department and slug checks", () => {
  it("refuses a foreign slug before any write", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await decideAgainAction("other", "ops", IDLE, form({}));
    expect(state.status).toBe("error");
    expect(reprocessTerminalPunches).not.toHaveBeenCalled();
  });

  it("refuses a department outside the organisation", async () => {
    const state = await decideAgainAction("gaa", "elsewhere", IDLE, form({}));
    expect(state.status).toBe("error");
    expect(reprocessTerminalPunches).not.toHaveBeenCalled();
  });
});

describe("decideAgainAction", () => {
  it("summarises and says when more are waiting", async () => {
    vi.mocked(reprocessTerminalPunches).mockResolvedValue({
      ok: true,
      value: {
        processed: 2,
        remaining: 3,
        outcomes: {
          recorded: 2,
          already_recorded: 0,
          repeat: 0,
          no_shift: 0,
          unmapped: 0,
          refused: 0,
        },
      },
    });
    const state = await decideAgainAction("gaa", "ops", IDLE, form({}));
    expect(state.status).toBe("done");
    expect(state.message).toContain("2 recorded");
    expect(state.message).toContain("3 more are waiting: decide again");
  });

  it("shows the API's refusal", async () => {
    vi.mocked(reprocessTerminalPunches).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Not allowed here",
    });
    const state = await decideAgainAction("gaa", "ops", IDLE, form({}));
    expect(state).toEqual({ status: "error", message: "Not allowed here" });
  });
});

describe("linkDeviceAction", () => {
  it("rejects a device ID with spaces without calling the API", async () => {
    const state = await linkDeviceAction(
      "gaa",
      "ops",
      IDLE,
      form({ device_user_id: "a b", user_id: USER })
    );
    expect(state.status).toBe("error");
    expect(addTerminalUser).not.toHaveBeenCalled();
  });

  it("refuses a person who is not a member of the department", async () => {
    vi.mocked(loadTerminalMembers).mockResolvedValue({ ok: true, value: [] });
    const state = await linkDeviceAction(
      "gaa",
      "ops",
      IDLE,
      form({ device_user_id: "12", user_id: USER })
    );
    expect(state.status).toBe("error");
    expect(addTerminalUser).not.toHaveBeenCalled();
  });

  it("links with the checked department", async () => {
    vi.mocked(loadTerminalMembers).mockResolvedValue({
      ok: true,
      value: [{ user_id: USER }] as never,
    });
    vi.mocked(addTerminalUser).mockResolvedValue({
      ok: true,
      value: { device_user_id: "12", employee_name: "Ada" } as never,
    });
    const state = await linkDeviceAction(
      "gaa",
      "ops",
      IDLE,
      form({ device_user_id: " 12 ", user_id: USER, department_id: "evil" })
    );
    expect(state.status).toBe("done");
    expect(addTerminalUser).toHaveBeenCalledWith("tok-1", {
      department_id: "ops",
      device_user_id: "12",
      user_id: USER,
    });
  });
});

describe("removeLinkAction", () => {
  it("refuses an id that is not one of the department's links", async () => {
    vi.mocked(loadTerminalUsers).mockResolvedValue({
      ok: true,
      value: { data: [], count: 0 },
    });
    const state = await removeLinkAction(
      "gaa",
      "ops",
      IDLE,
      form({ terminal_user_id: LINK })
    );
    expect(state.status).toBe("error");
    expect(removeTerminalUser).not.toHaveBeenCalled();
  });

  it("removes a link the department owns", async () => {
    vi.mocked(loadTerminalUsers).mockResolvedValue({
      ok: true,
      value: {
        data: [
          { id: LINK, device_user_id: "12", employee_name: "Ada" },
        ] as never,
        count: 1,
      },
    });
    vi.mocked(removeTerminalUser).mockResolvedValue({ ok: true, value: true });
    const state = await removeLinkAction(
      "gaa",
      "ops",
      IDLE,
      form({ terminal_user_id: LINK })
    );
    expect(state.status).toBe("done");
    expect(removeTerminalUser).toHaveBeenCalledWith("tok-1", LINK);
  });
});

describe("importPunchesAction", () => {
  const send = (
    file: File | null = new File(["7 2026-12-05 08:00:00"], "log.txt"),
    terminal = " Main gate ",
    departmentId = "ops"
  ) => {
    const data = form({ terminal });
    if (file) {
      data.set("file", file);
    }
    return importPunchesAction("gaa", departmentId, IDLE, data);
  };
  const OUTCOMES = {
    already_recorded: 0,
    no_shift: 1,
    recorded: 2,
    refused: 0,
    repeat: 0,
    unmapped: 0,
  };

  it("sends the file with the checked department and tells the result", async () => {
    vi.mocked(importTerminalPunches).mockResolvedValue({
      ok: true,
      value: {
        duplicates: 4,
        errors: [{ line: 9, message: "No time" }],
        new_punches: 3,
        outcomes: OUTCOMES,
      } as never,
    });
    const state = await send();
    expect(state).toMatchObject({
      message: "3 new punches imported.",
      result: { duplicates: 4, new_punches: 3 },
      status: "done",
      terminal: "Main gate",
    });
    const [token, body] = vi.mocked(importTerminalPunches).mock.calls[0] ?? [];
    expect(token).toBe("tok-1");
    expect(body?.get("department_id")).toBe("ops");
    expect(body?.get("terminal")).toBe("Main gate");
    expect(body?.get("file")).toBeInstanceOf(File);
  });

  it("refuses a missing file, a file over 1 MB, no name and another department", async () => {
    const big = new File([new Uint8Array(1024 * 1024 + 1)], "log.txt");
    for (const wrong of [
      send(null),
      send(big),
      send(undefined, " "),
      send(undefined, "x".repeat(61)),
      send(undefined, "Gate", "elsewhere"),
    ]) {
      expect((await wrong).status).toBe("error");
    }
    expect(importTerminalPunches).not.toHaveBeenCalled();
  });

  it("says the result is unknown when no answer came", async () => {
    vi.mocked(importTerminalPunches).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const state = await send();
    expect(state.message).toContain("nothing is imported twice");
    expect(state.terminal).toBe("Main gate");
  });

  it("names the size when the API finds the file too large", async () => {
    vi.mocked(importTerminalPunches).mockResolvedValue({
      ok: false,
      reason: "unavailable",
      status: 413,
    });
    expect((await send()).message).toContain("larger than 1 MB");
  });
});
