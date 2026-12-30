import { beforeEach, expect, it, vi } from "vitest";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { addStandardSetup, renameDepartment } from "@/lib/hr-setup-department";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { addStandardSetupAction, renameDepartmentAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    organisation: { id: "org-1", slug: "gaa" },
    state: "granted",
  })),
}));
vi.mock("@/lib/hr-setup", () => ({
  addDepartment: vi.fn(),
  loadSetupDepartments: vi.fn(),
}));
vi.mock("@/lib/hr-setup-department", () => ({
  addStandardSetup: vi.fn(),
  hasStandardSetup: (id: string) => id === "gms",
  renameDepartment: vi.fn(),
}));

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadSetupDepartments).mockResolvedValue({
    departments: [{ id: "gms" }, { id: "ops", name: "Ops" }] as never,
    ok: true,
  });
  vi.mocked(renameDepartment).mockResolvedValue({
    ok: true,
    value: { name: "Operations" },
  });
  vi.mocked(addStandardSetup).mockResolvedValue({
    ok: true,
    value: {} as never,
  });
});

it("renames a department of this organisation only", async () => {
  expect(
    await renameDepartmentAction(
      "gaa",
      SETUP_FORM_IDLE,
      form({ department: "ops", name: " Operations ", shown_name: "Ops" })
    )
  ).toEqual({ message: "Saved as Operations.", status: "done" });
  expect(renameDepartment).toHaveBeenCalledWith("tok-1", "ops", "Operations");
  for (const values of [
    { department: "foreign", name: "Mine", shown_name: "Mine" },
    { department: "ops", name: " ", shown_name: "Ops" },
    { department: "ops", name: "x".repeat(256), shown_name: "Ops" },
    { department: "ops", name: "New", shown_name: "Older name" },
  ]) {
    const state = await renameDepartmentAction(
      "gaa",
      SETUP_FORM_IDLE,
      form(values)
    );
    expect(state.status).toBe("error");
  }
  expect(renameDepartment).toHaveBeenCalledTimes(1);
});

it("adds the ready-made setup only where there is one", async () => {
  const add = (department: string) =>
    addStandardSetupAction("gaa", SETUP_FORM_IDLE, form({ department }));
  expect((await add("ops")).status).toBe("error");
  expect((await add("foreign")).status).toBe("error");
  expect(addStandardSetup).not.toHaveBeenCalled();
  expect((await add("gms")).status).toBe("done");
  expect(addStandardSetup).toHaveBeenCalledWith("tok-1", "gms");
});
