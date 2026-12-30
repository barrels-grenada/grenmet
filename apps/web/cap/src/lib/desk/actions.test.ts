import { beforeEach, describe, expect, it, vi } from "vitest";
import { REFUSED_GATE, STAFF_ID, staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/report-error", () => report);
const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    error instanceof Error && error.name === "AuthApiError",
}));

import { runDeskAction } from "./actions";

function apiError(
  status: number,
  detail: unknown,
  errors: { type: string; loc: (string | number)[]; msg: string }[] = []
) {
  return Object.assign(new Error(String(detail)), {
    detail,
    errors,
    name: "AuthApiError",
    status,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runDeskAction", () => {
  it("asks the user to sign in and does not call the API when signed out", async () => {
    gate.getDeskGate.mockResolvedValue({ status: "signed-out" });
    const work = vi.fn();
    const result = await runDeskAction("settingsManage", STAFF_ID, work);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("session");
    expect(work).not.toHaveBeenCalled();
  });

  it("refuses without the permission and never calls the API", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate({ settingsManage: false }));
    const work = vi.fn();
    const result = await runDeskAction("settingsManage", STAFF_ID, work);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("not-allowed");
    expect(work).not.toHaveBeenCalled();
  });

  it("returns the data with the staff token on success", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    const work = vi.fn().mockResolvedValue({ saved: true });
    const result = await runDeskAction("settingsManage", STAFF_ID, work);
    expect(result).toEqual({ data: { saved: true }, ok: true });
    expect(work).toHaveBeenCalledWith("token-test");
  });

  it("takes the notice of an earlier refusal away once an action was done", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    jar.get.mockReturnValue({ value: "other.1" });
    await runDeskAction("settingsManage", STAFF_ID, () =>
      Promise.reject(apiError(422, "Sender is required."))
    );
    expect(jar.set).not.toHaveBeenCalled();
    await runDeskAction("settingsManage", STAFF_ID, async () => "saved");
    expect(jar.set).toHaveBeenCalledWith(
      "__Host-cap_desk_not_done",
      "",
      expect.objectContaining({ maxAge: 0, path: "/", secure: true })
    );
    jar.set.mockClear();
    for (const value of [
      "emergency.1",
      "submit.1",
      "approve.1",
      "publish.1",
      "expire.1",
    ]) {
      jar.get.mockReturnValue({ value });
      await runDeskAction("settingsManage", STAFF_ID, async () => "saved");
      expect(jar.set).not.toHaveBeenCalled();
    }
  });

  it("turns an expected API refusal into a readable error without reporting it", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    const result = await runDeskAction("settingsManage", STAFF_ID, () =>
      Promise.reject(apiError(422, "Sender is required."))
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
      expect(result.error.items).toEqual(["Sender is required."]);
    }
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("shows the field-level problems of a 422 with its generic detail", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    const result = await runDeskAction("settingsManage", STAFF_ID, () =>
      Promise.reject(
        apiError(422, "Validation error", [
          {
            loc: ["body", "info", 0, "web"],
            msg: "web must be one address",
            type: "value_error",
          },
        ])
      )
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
      expect(result.error.title).toBe("Some values could not be saved.");
      expect(result.error.items).toEqual([
        "info › 0 › web: web must be one address",
      ]);
    }
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("keeps the detail string when a 422 carries an empty errors list", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    const result = await runDeskAction("settingsManage", STAFF_ID, () =>
      Promise.reject(apiError(422, "Sender is required.", []))
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.items).toEqual(["Sender is required."]);
  });

  it("reports an unexpected failure and says the service did not answer", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    const boom = new TypeError("socket closed");
    const result = await runDeskAction("settingsManage", STAFF_ID, () =>
      Promise.reject(boom)
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("unavailable");
    expect(report.reportError).toHaveBeenCalledWith(boom, "cap-desk-action");
  });

  it("does nothing for a page that another account opened, and names who is signed in", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    const work = vi.fn();
    const result = await runDeskAction("settingsManage", "somebody-else", work);
    expect(result).toMatchObject({
      error: {
        kind: "account",
        status: 412,
        title: "Not done: Forecaster is signed in now.",
      },
      ok: false,
    });
    expect(work).not.toHaveBeenCalled();
  });

  it("says who is signed in before it says that they lack the permission", async () => {
    gate.getDeskGate.mockResolvedValue(REFUSED_GATE);
    const result = await runDeskAction(
      "settingsManage",
      "somebody-else",
      vi.fn()
    );
    expect(result).toMatchObject({ error: { kind: "account" }, ok: false });
  });

  it("asks for a reload when the page names no account", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    const work = vi.fn();
    const result = await runDeskAction("settingsManage", null, work);
    expect(result).toMatchObject({
      error: { kind: "account", status: 422 },
      ok: false,
    });
    expect(work).not.toHaveBeenCalled();
  });
});
