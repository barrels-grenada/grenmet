import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ decideJoinRequest: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
const gate = vi.hoisted(() => ({ requireGate: vi.fn() }));

vi.mock("@/lib/api", () => api);
vi.mock("@/lib/report-error", () => report);
vi.mock("@/lib/staff-gate", () => gate);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

const { answerJoinRequestAction } = await import("./join-request-actions");

const ID = "jreq_0123456789abcdef01234567";

function answer(value: string, id = ID): Promise<never> {
  const data = new FormData();
  data.set("request_id", id);
  data.set("answer", value);
  return answerJoinRequestAction(data);
}

describe("answerJoinRequestAction", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    gate.requireGate.mockResolvedValue({ status: "staff", accessToken: "tok" });
  });

  it("sends the answer and says what happened", async () => {
    await expect(answer("accept")).rejects.toThrow(
      "REDIRECT:/organisations?notice=join-accepted"
    );
    expect(api.decideJoinRequest).toHaveBeenCalledWith("tok", ID, true);
    await expect(answer("decline")).rejects.toThrow("notice=join-declined");
    expect(api.decideJoinRequest).toHaveBeenLastCalledWith("tok", ID, false);
  });

  it("sends nothing for a refused account or a made-up form", async () => {
    await expect(answer("accept", "x")).rejects.toThrow("notice=join-invalid");
    gate.requireGate.mockResolvedValue({ status: "refused", email: "a@b.gd" });
    await expect(answer("accept")).rejects.toThrow("REDIRECT:/");
    expect(api.decideJoinRequest).not.toHaveBeenCalled();
  });

  it("asks for the code when the API wants a step-up", async () => {
    api.decideJoinRequest.mockRejectedValue(
      new AuthApiError(403, "Step-up", [], "step_up_required")
    );
    await expect(answer("accept")).rejects.toThrow("notice=step-up-required");
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("names an answered request and reports a server fault", async () => {
    api.decideJoinRequest.mockRejectedValue(new AuthApiError(409, "closed"));
    await expect(answer("accept")).rejects.toThrow("notice=join-closed");
    expect(report.reportError).not.toHaveBeenCalled();
    api.decideJoinRequest.mockRejectedValue(new AuthApiError(500, "boom"));
    await expect(answer("accept")).rejects.toThrow("notice=join-failed");
    expect(report.reportError).toHaveBeenCalledOnce();
    api.decideJoinRequest.mockRejectedValue(new AuthApiError(401, "ended"));
    await expect(answer("accept")).rejects.toThrow("sign_in=expired");
  });
});
