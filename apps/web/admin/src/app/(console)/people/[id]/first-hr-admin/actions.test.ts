import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  appointFirstHrAdmin: vi.fn(),
  verifyStepUp: vi.fn(),
  requireGate: vi.fn(),
}));
vi.mock("@/lib/roles-api", () => api);
vi.mock("@/lib/step-up-api", () => api);
vi.mock("@/lib/staff-gate", () => api);
vi.mock("@barrelsgd/auth", () => ({ isAuthApiError: (e: unknown) => !!e }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
}));
const id = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
beforeEach(() => {
  vi.resetAllMocks();
  api.requireGate.mockResolvedValue({
    status: "staff",
    isSuperuser: true,
    userId: "other",
    accessToken: "token",
  });
});
async function submit() {
  const { appoint } = await import("./actions");
  const form = new FormData();
  form.set("org", "one");
  form.set("code", "123 456");
  return appoint(id, form);
}
it("checks proof before writing once", async () => {
  await expect(submit()).rejects.toThrow("notice=appointed");
  expect(api.verifyStepUp).toHaveBeenCalledWith("token", { code: "123456" });
  expect(api.appointFirstHrAdmin).toHaveBeenCalledWith("token", "one", id);
  expect(api.appointFirstHrAdmin).toHaveBeenCalledTimes(1);
});
it("never grants after a refused code", async () => {
  api.verifyStepUp.mockRejectedValue({ status: 400 });
  await expect(submit()).rejects.toThrow("notice=code");
  expect(api.appointFirstHrAdmin).not.toHaveBeenCalled();
});
it.each([
  ["hr_admin_exists", "taken"],
  ["email_verification_required", "verify"],
  ["step_up_required", "code"],
])("handles %s without retry", async (code, notice) => {
  api.appointFirstHrAdmin.mockRejectedValue({
    status: code === "hr_admin_exists" ? 409 : 403,
    code,
  });
  await expect(submit()).rejects.toThrow(`notice=${notice}`);
  expect(api.appointFirstHrAdmin).toHaveBeenCalledTimes(1);
});
it.each([
  ["a person who is not a superuser", { isSuperuser: false }],
  ["somebody who was refused", { status: "refused" }],
  ["the person themselves", { userId: id }],
])("does nothing for %s", async (_who, change) => {
  api.requireGate.mockResolvedValue({
    status: "staff",
    isSuperuser: true,
    userId: "other",
    accessToken: "token",
    ...change,
  });
  await expect(submit()).rejects.toThrow("/people");
  expect(api.verifyStepUp).not.toHaveBeenCalled();
  expect(api.appointFirstHrAdmin).not.toHaveBeenCalled();
});
