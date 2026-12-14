import { describe, expect, it } from "vitest";
import {
  parseScanAccess,
  parseScanAdd,
  scanNoticeFor,
  scanNoticeForError,
} from "./scan-form";

const REASON = "Rehearsal staff for the 14 Dec event";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("parseScanAdd", () => {
  it("takes an email and an access level", () => {
    const parsed = parseScanAdd(
      form({ user: " ann@example.gd ", access: "organiser", reason: REASON })
    );
    expect(parsed).toEqual({
      ok: true,
      value: { email: "ann@example.gd", access: "organiser", reason: REASON },
    });
  });

  it("sends an account id as user_id", () => {
    const id = "0b8f6f0e-6a53-4a0e-9a9b-3f1f2c5d7e11";
    const parsed = parseScanAdd(
      form({ user: id, access: "gate_lead", reason: REASON })
    );
    expect(parsed).toEqual({
      ok: true,
      value: { user_id: id, access: "gate_lead", reason: REASON },
    });
  });

  it("refuses none, a short reason and a bad email", () => {
    expect(
      parseScanAdd(form({ user: "a@b.gd", access: "none", reason: REASON })).ok
    ).toBe(false);
    expect(
      parseScanAdd(
        form({ user: "a@b.gd", access: "organiser", reason: "short" })
      ).ok
    ).toBe(false);
    expect(
      parseScanAdd(
        form({ user: "not an email", access: "organiser", reason: REASON })
      ).ok
    ).toBe(false);
  });
});

describe("parseScanAccess", () => {
  it("accepts the three levels and rejects anything else", () => {
    for (const access of ["none", "gate_lead", "organiser"]) {
      expect(parseScanAccess(form({ access, reason: REASON })).ok).toBe(true);
    }
    expect(parseScanAccess(form({ access: "owner", reason: REASON })).ok).toBe(
      false
    );
    expect(parseScanAccess(form({ access: "none", reason: "" })).ok).toBe(
      false
    );
  });
});

describe("scanNoticeForError", () => {
  it("maps expected refusals to known notices", () => {
    expect(scanNoticeForError("add", 404, "Account not found")).toEqual({
      code: "scan-no-account",
      known: true,
    });
    expect(scanNoticeForError("set", 404, "Member not found")).toEqual({
      code: "scan-missing",
      known: true,
    });
    expect(
      scanNoticeForError(
        "set",
        409,
        "Turn on Barrels Scan for this organisation first"
      )
    ).toEqual({ code: "scan-not-entitled", known: true });
    expect(
      scanNoticeForError("set", 409, "Owners and admins hold every")
    ).toEqual({ code: "scan-owner", known: true });
    expect(scanNoticeForError("add", 409, "Already a member")).toEqual({
      code: "scan-already",
      known: true,
    });
    expect(scanNoticeForError("add", 403, "superuser_mfa_required")).toEqual({
      code: "scan-mfa",
      known: true,
    });
  });

  it("reports what it does not expect", () => {
    expect(scanNoticeForError("set", 500, "boom").known).toBe(false);
    expect(scanNoticeForError("set", 403, "nope").known).toBe(false);
  });

  it("looks notices up safely", () => {
    expect(scanNoticeFor("scan-added")?.tone).toBe("ok");
    expect(scanNoticeFor("constructor")).toBeUndefined();
    expect(scanNoticeFor(undefined)).toBeUndefined();
  });
});
