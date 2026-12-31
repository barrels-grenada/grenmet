import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  acknowledgeHandover: vi.fn(),
  createHandover: vi.fn(),
  getHandover: vi.fn(),
  getHandoverPdf: vi.fn(),
  listHandovers: vi.fn(),
  listLogs: vi.fn(),
  listMyMemberships: vi.fn(),
  setLogEntryFollowUp: vi.fn(),
  takeBackHandover: vi.fn(),
  OpsApiError: class extends Error {
    readonly status: number;
    constructor(status: number) {
      super(String(status));
      this.status = status;
    }
  },
}));
vi.mock("@/lib/api", () => api);

import {
  changeFollowUp,
  fetchHandoverPdf,
  HANDOVER_CONFLICTS,
  handOver,
  takeBack,
  takeOver,
} from "./handover";
import { handoverFormSchema } from "./inputs";
import { toLocalInput } from "./log-day";

const form = { from: "2026-12-21T06:00", to: "2026-12-21T18:00" };

beforeEach(() => {
  vi.resetAllMocks();
  api.listMyMemberships.mockResolvedValue([
    {
      status: "active",
      organisation: { id: "org_1", slug: "gaa", name: "Airport" },
    },
  ]);
});

describe("the hand-over form", () => {
  it("reads the times as Grenada time", () => {
    expect(handoverFormSchema.parse(form)).toMatchObject({
      from: "2026-12-21T06:00:00-04:00",
      to: "2026-12-21T18:00:00-04:00",
    });
  });

  it("refuses a shift that ends before it starts or is over 31 days", () => {
    for (const bad of [
      { from: form.to, to: form.from },
      { from: "2026-10-01T06:00", to: form.to },
      { from: "yesterday", to: form.to },
    ]) {
      expect(handoverFormSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("offers an end time that is never before now", () => {
    expect(toLocalInput(new Date("2026-12-21T22:00:30Z"), true)).toBe(
      "2026-12-21T18:01"
    );
    expect(toLocalInput(new Date("2026-12-21T22:00:30Z"))).toBe(
      "2026-12-21T18:00"
    );
  });
});

describe("handover writes", () => {
  it("sends the period and the note", async () => {
    const input = handoverFormSchema.parse({ ...form, note: " Quiet " });
    expect((await handOver("tok", "gaa", "olg_1", input)).kind).toBe("ok");
    expect(api.createHandover).toHaveBeenCalledWith("tok", "org_1", "olg_1", {
      period_from: "2026-12-21T06:00:00-04:00",
      period_to: "2026-12-21T18:00:00-04:00",
      note: "Quiet",
    });
  });

  it("says why a second acknowledgement is refused", async () => {
    api.acknowledgeHandover.mockRejectedValue(new api.OpsApiError(409));
    const result = await takeOver("tok", "gaa", "olh_1");
    expect(result).toMatchObject({ kind: "conflict" });
    expect("message" in result && result.message).toContain("Already");
  });

  it("shows the API's reason for a refusal", async () => {
    api.createHandover.mockRejectedValue(
      Object.assign(new api.OpsApiError(422), {
        detail: "The shift cannot end in the future",
      })
    );
    const input = handoverFormSchema.parse(form);
    expect(await handOver("tok", "gaa", "olg_1", input)).toEqual({
      kind: "failed",
      message: "The shift cannot end in the future",
      refused: true,
    });
  });

  it("is not found for an organisation the person is not in", async () => {
    expect((await takeOver("tok", "other", "olh_1")).kind).toBe("not-found");
    expect(api.acknowledgeHandover).not.toHaveBeenCalled();
    expect(await fetchHandoverPdf("tok", "other", "olh_1")).toBe(404);
  });

  const VERSION = "2026-12-23T10:00:00.123456Z";

  it("marks and closes an open item", async () => {
    expect(
      await changeFollowUp("tok", "gaa", "ole_1", {
        change: "open",
        version: VERSION,
      })
    ).toEqual({
      kind: "ok",
      message: "Marked as an open item.",
    });
    expect(
      await changeFollowUp("tok", "gaa", "ole_1", {
        change: "close",
        version: VERSION,
      })
    ).toEqual({
      kind: "ok",
      message: "Item closed.",
    });
    expect(api.setLogEntryFollowUp.mock.calls).toEqual([
      ["tok", "org_1", "ole_1", true, VERSION],
      ["tok", "org_1", "ole_1", false, VERSION],
    ]);
    api.setLogEntryFollowUp.mockRejectedValue(new api.OpsApiError(409));
    expect(
      await changeFollowUp("tok", "gaa", "ole_1", {
        change: "close",
        version: VERSION,
      })
    ).toEqual({
      kind: "conflict",
      message: HANDOVER_CONFLICTS.followUp,
    });
  });

  it("withdraws a handover, or says why not", async () => {
    expect((await takeBack("tok", "gaa", "olh_1")).kind).toBe("ok");
    expect(api.takeBackHandover).toHaveBeenCalledWith("tok", "org_1", "olh_1");
    api.takeBackHandover.mockRejectedValue(new api.OpsApiError(409));
    expect(await takeBack("tok", "gaa", "olh_1")).toEqual({
      kind: "conflict",
      message: HANDOVER_CONFLICTS.takeBack,
    });
    expect((await takeBack("tok", "other", "olh_1")).kind).toBe("not-found");
  });

  it("passes a PDF refusal on and hides an API failure", async () => {
    api.getHandoverPdf.mockRejectedValue(new api.OpsApiError(403));
    expect(await fetchHandoverPdf("tok", "gaa", "olh_1")).toBe(403);
    api.getHandoverPdf.mockRejectedValue(new Error("boom"));
    expect(await fetchHandoverPdf("tok", "gaa", "olh_1")).toBe(502);
  });
});
