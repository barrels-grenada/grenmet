import type { WarningPublic } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import type { WarningFormValues } from "./warnings";
import {
  checkRule,
  countdown,
  deskAccess,
  EMPTY_FORM,
  issueRule,
  sectionOf,
  statusLabel,
  validateCancelReason,
  validateWarningForm,
} from "./warnings";

const RE_1 = /10 minutes/u;
const RE_2 = /already ended/u;
const RE_3 = /after the start/u;
const RE_4 = /24 hours/u;
const RE_5 = /24 hours ahead/u;
const RE_6 = /needs a wind speed/u;
const RE_7 = /lighter/u;
const RE_8 = /NNNN/u;
const RE_9 = /checked/u;

const RE_ENDED_T = /validity has ended/u;
const NOW = new Date("2026-12-10T14:30:00Z");
const GOOD: WarningFormValues = {
  ...EMPTY_FORM,
  aerodrome: "tgpy",
  phenomenon: "thunderstorm",
  trend: "no_change",
  validFrom: "2026-12-10T14:30",
  validTo: "2026-12-10T16:30",
};

function warning(over: Partial<WarningPublic>): WarningPublic {
  return {
    aerodrome: "TGPY",
    cancel_reason: null,
    cancel_text: null,
    cancelled_at: null,
    cancelled_by: null,
    checked_at: null,
    checked_by: null,
    created_at: "2026-12-10T14:00:00Z",
    drafted_by: "alice",
    gust_kt: null,
    id: "w1",
    issued_at: null,
    issued_by: null,
    kind: "aerodrome",
    observed: false,
    phenomenon: "thunderstorm",
    remarks: null,
    revision: 1,
    runway: null,
    sequence: null,
    status: "draft",
    text: "TEXT",
    trend: "no_change",
    valid_from: "2026-12-10T14:30:00Z",
    valid_to: "2026-12-10T16:30:00Z",
    wind_direction_deg: null,
    wind_speed_kt: null,
    ...over,
  } as WarningPublic;
}

describe("validateWarningForm", () => {
  it("accepts a good form and upper-cases the aerodrome", () => {
    const result = validateWarningForm(GOOD, NOW);
    expect(result.errors).toEqual({});
    expect(result.payload?.aerodrome).toBe("TGPY");
    expect(result.payload?.valid_to).toBe("2026-12-10T16:30:00.000Z");
  });

  it("starts on MBIA and leaves the forecaster's judgement unset", () => {
    expect(EMPTY_FORM.aerodrome).toBe("TGPY");
    const { errors, payload } = validateWarningForm(
      { ...GOOD, phenomenon: "", trend: "" },
      NOW
    );
    expect(errors.phenomenon).toBe("Choose the phenomenon");
    expect(errors.trend).toBe("Choose the trend");
    expect(payload).toBeUndefined();
  });

  it("refuses a start more than 10 minutes ago, allows 10", () => {
    expect(
      validateWarningForm({ ...GOOD, validFrom: "2026-12-10T14:20" }, NOW)
        .errors.validFrom
    ).toBeUndefined();
    expect(
      validateWarningForm({ ...GOOD, validFrom: "2026-12-10T14:19" }, NOW)
        .errors.validFrom
    ).toMatch(RE_1);
  });

  it("refuses an ended, reversed, over-long or too-distant validity", () => {
    expect(
      validateWarningForm(
        { ...GOOD, validFrom: "2026-12-10T14:25", validTo: "2026-12-10T14:29" },
        NOW
      ).errors.validTo
    ).toMatch(RE_2);
    expect(
      validateWarningForm({ ...GOOD, validTo: "2026-12-10T14:00" }, NOW).errors
        .validTo
    ).toMatch(RE_3);
    expect(
      validateWarningForm({ ...GOOD, validTo: "2026-12-11T14:31" }, NOW).errors
        .validTo
    ).toMatch(RE_4);
    expect(
      validateWarningForm(
        { ...GOOD, validFrom: "2026-12-11T14:31", validTo: "2026-12-11T15:00" },
        NOW
      ).errors.validFrom
    ).toMatch(RE_5);
  });

  it("checks the aerodrome, kind and phenomenon pair, wind and runway", () => {
    expect(
      validateWarningForm({ ...GOOD, aerodrome: "TG1" }, NOW).errors.aerodrome
    ).toBeDefined();
    expect(
      validateWarningForm({ ...GOOD, phenomenon: "wind_shear" }, NOW).errors
        .phenomenon
    ).toBeDefined();
    expect(
      validateWarningForm({ ...GOOD, kind: "wind_shear" }, NOW).errors
        .phenomenon
    ).toBeDefined();
    expect(
      validateWarningForm({ ...GOOD, windDirection: "90" }, NOW).errors
        .windDirection
    ).toMatch(RE_6);
    expect(
      validateWarningForm({ ...GOOD, gust: "10", windSpeed: "20" }, NOW).errors
        .gust
    ).toMatch(RE_7);
    expect(
      validateWarningForm({ ...GOOD, windSpeed: "251" }, NOW).errors.windSpeed
    ).toBeDefined();
    expect(
      validateWarningForm({ ...GOOD, runway: "10/28" }, NOW).errors.runway
    ).toBeUndefined();
    expect(
      validateWarningForm({ ...GOOD, runway: "XX" }, NOW).errors.runway
    ).toBeDefined();
  });

  it("keeps remarks to the AFTN set", () => {
    expect(
      validateWarningForm({ ...GOOD, remarks: "a=b" }, NOW).errors.remarks
    ).toBeDefined();
    expect(
      validateWarningForm({ ...GOOD, remarks: "line\nbreak" }, NOW).errors
        .remarks
    ).toBeDefined();
    expect(
      validateWarningForm({ ...GOOD, remarks: "see nnnn" }, NOW).errors.remarks
    ).toMatch(RE_8);
    expect(
      validateWarningForm({ ...GOOD, remarks: "TS NR RWY 10/28." }, NOW).errors
        .remarks
    ).toBeUndefined();
  });

  it("applies the same text rule to the cancel reason", () => {
    expect(validateCancelReason("")).toBeNull();
    expect(validateCancelReason("Storm moved away.")).toBeNull();
    expect(validateCancelReason("a=b")).not.toBeNull();
    expect(validateCancelReason("x".repeat(301))).not.toBeNull();
  });
});

describe("sectionOf", () => {
  it("puts each warning in one section", () => {
    const future = {
      valid_from: "2026-12-10T15:00:00Z",
      valid_to: "2026-12-10T17:00:00Z",
    };
    expect(sectionOf(warning({ status: "issued" }), NOW)).toBe("in_force");
    expect(sectionOf(warning({ status: "issued", ...future }), NOW)).toBe(
      "upcoming"
    );
    expect(sectionOf(warning({ status: "draft" }), NOW)).toBe("waiting");
    expect(sectionOf(warning({ status: "cancelled" }), NOW)).toBe("recent");
    expect(
      sectionOf(
        warning({
          status: "issued",
          valid_to: "2026-12-10T14:00:00Z",
          valid_from: "2026-12-10T13:00:00Z",
        }),
        NOW
      )
    ).toBe("recent");
  });
});

describe("free-text messages", () => {
  it("names the field in the message", () => {
    expect(
      validateWarningForm({ ...GOOD, remarks: "a=b" }, NOW).errors.remarks
    ).toBe("Remarks use letters, digits, spaces and - ? : ( ) . , ' / + only");
    expect(
      validateWarningForm({ ...GOOD, remarks: "see NNNN" }, NOW).errors.remarks
    ).toBe("Remarks cannot contain NNNN or ZCZC");
    expect(validateCancelReason("a=b")).toBe(
      "A reason use letters, digits, spaces and - ? : ( ) . , ' / + only"
    );
    expect(validateCancelReason("zczc")).toBe(
      "A reason cannot contain NNNN or ZCZC"
    );
  });
});

describe("second-person rules and status", () => {
  it("refuses check and issue once validity has ended", () => {
    const late = new Date("2026-12-10T17:00:00Z");
    const draft = warning({});
    expect(checkRule(draft, "bob", late).reason).toMatch(RE_ENDED_T);
    expect(
      issueRule(
        warning({ checked_by: "bob", status: "checked" }),
        "alice",
        late
      ).reason
    ).toMatch(RE_ENDED_T);
  });

  it("stops the drafter checking and the checker issuing", () => {
    const draft = warning({});
    expect(checkRule(draft, "alice", NOW).allowed).toBe(false);
    expect(checkRule(draft, "bob", NOW).allowed).toBe(true);
    expect(issueRule(draft, "bob", NOW)).toMatchObject({ allowed: false });
    const checked = warning({ checked_by: "bob", status: "checked" });
    expect(issueRule(checked, "bob", NOW).allowed).toBe(false);
    expect(issueRule(checked, "bob", NOW).reason).toMatch(RE_9);
    expect(issueRule(checked, "alice", NOW).allowed).toBe(true);
  });

  it("lets the author check but not issue their own check while the database rule stands (setting off)", () => {
    const draft = warning({});
    expect(checkRule(draft, "alice", NOW, false).allowed).toBe(true);
    expect(issueRule(draft, "alice", NOW, false).reason).toBe(
      "Check it first."
    );
    const checked = warning({ checked_by: "bob", status: "checked" });
    const own = issueRule(checked, "bob", NOW, false);
    expect(own.allowed).toBe(false);
    expect(own.reason).toContain("not available yet");
    expect(issueRule(checked, "carol", NOW, false).allowed).toBe(true);
  });

  it("reads an issued warning past its end as Expired and counts down", () => {
    const issued = warning({ status: "issued" });
    expect(statusLabel(issued, NOW)).toBe("In force");
    expect(statusLabel(issued, new Date("2026-12-10T17:00:00Z"))).toBe(
      "Expired"
    );
    expect(countdown(issued.valid_to, NOW)).toBe("2 h 00 min left");
    expect(countdown(issued.valid_to, new Date("2026-12-10T16:00:00Z"))).toBe(
      "30 min left"
    );
    expect(countdown(issued.valid_to, new Date("2026-12-10T17:00:00Z"))).toBe(
      "Expired"
    );
  });
});

describe("statusLabel for ended statuses", () => {
  it("reads superseded and discarded warnings as such, not Expired", () => {
    expect(statusLabel(warning({ status: "superseded" }), NOW)).toBe(
      "Superseded"
    );
    expect(statusLabel(warning({ status: "discarded" }), NOW)).toBe(
      "Discarded"
    );
    expect(statusLabel(warning({ status: "expired" }), NOW)).toBe("Expired");
  });
});

describe("deskAccess", () => {
  it("shows nothing while access is unknown", () => {
    expect(deskAccess(undefined)).toEqual({
      canCancel: false,
      canCheck: false,
      canIssue: false,
    });
  });
  it("needs the issue key to issue, and the issue key does not cancel", () => {
    expect(deskAccess(["aviationmet.warnings.check"]).canIssue).toBe(false);
    expect(deskAccess(["aviationmet.warnings.issue"])).toEqual({
      canCancel: false,
      canCheck: false,
      canIssue: true,
    });
  });
  it("needs the check key to check", () => {
    expect(deskAccess(["aviationmet.warnings.issue"]).canCheck).toBe(false);
    expect(deskAccess(["aviationmet.warnings.check"]).canCheck).toBe(true);
  });
  it("lets the cancel key cancel without issuing", () => {
    expect(deskAccess(["aviationmet.warnings.cancel"])).toEqual({
      canCancel: true,
      canCheck: false,
      canIssue: false,
    });
  });
});
