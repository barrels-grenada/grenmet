import type { TafPublic } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import type { TafFormValues } from "./taf";
import {
  amendRule,
  cancelRule,
  canDiscard,
  changedText,
  checkRule,
  EMPTY_TAF_FORM,
  hasMoved,
  issuedLeadText,
  issueRule,
  leadTimeText,
  notStandingReason,
  parseClouds,
  placesIn,
  routineWindowError,
  sectionOf,
  statusLabel,
  tafAccess,
  tafActionError,
  validateTafForm,
  valuesFromTaf,
} from "./taf";

const RE_BKN20 = /BKN20/u;
const RE_START = /00, 06, 12 or 18Z/u;
const RE_24 = /24 hours/u;
const RE_WIND = /needs a wind speed/u;
const RE_CAVOK = /CAVOK/u;
const RE_INSIDE = /inside the TAF/u;
const RE_WHOLE_HOURS = /whole hours/u;
const RE_LATE = /late/u;

const NOW = new Date("2026-12-17T09:00:00Z");
const GOOD: TafFormValues = {
  ...EMPTY_TAF_FORM,
  aerodrome: "tgpy",
  base: {
    ...EMPTY_TAF_FORM.base,
    clouds: "SCT020 BKN030CB",
    direction: "090",
    speed: "12",
    visibility: "9999",
    weather: "-SHRA",
  },
  validFrom: "2026-12-17T12:00",
  validTo: "2026-12-18T12:00",
};

function taf(over: Partial<TafPublic> = {}): TafPublic {
  return {
    aerodrome: "TGPY",
    checked_at: null,
    checked_by: null,
    checked_by_name: null,
    created_at: "2026-12-17T08:00:00Z",
    delta: null,
    drafted_by: "alice",
    drafted_by_name: null,
    findings: [],
    forecast: null,
    id: "t1",
    issued_at: null,
    issue_from: null,
    issued_by: null,
    issued_by_name: null,
    lead_time_minutes: null,
    message_type: "TAF",
    place: null,
    reason: null,
    report_check: null,
    revision: 2,
    status: "draft",
    stopped: false,
    supersedes_id: null,
    text: "TAF TGPY",
    valid_from: "2026-12-17T12:00:00Z",
    valid_to: "2026-12-18T12:00:00Z",
    ...over,
  };
}

describe("routineWindowError", () => {
  it("accepts 24 h from 00, 06, 12 and 18Z", () => {
    for (const h of ["00", "06", "12", "18"]) {
      const from = new Date(`2026-12-17T${h}:00:00Z`);
      const to = new Date(from.getTime() + 24 * 3_600_000);
      expect(routineWindowError(from, to)).toBeNull();
    }
  });
  it("refuses another start hour or minute", () => {
    const to = new Date("2026-12-18T13:00:00Z");
    expect(routineWindowError(new Date("2026-12-17T13:00:00Z"), to)).toMatch(
      RE_START
    );
    expect(
      routineWindowError(
        new Date("2026-12-17T12:30:00Z"),
        new Date("2026-12-18T12:30:00Z")
      )
    ).toMatch(RE_START);
  });
  it("refuses a validity that is not 24 hours", () => {
    expect(
      routineWindowError(
        new Date("2026-12-17T12:00:00Z"),
        new Date("2026-12-18T00:00:00Z")
      )
    ).toMatch(RE_24);
  });
});

describe("validateTafForm", () => {
  it("builds the payload: upper-case ICAO, UTC times, coded groups", () => {
    const r = validateTafForm(GOOD, { kind: "new" }, NOW);
    expect(r.errors).toEqual({});
    expect(r.payload).toMatchObject({
      aerodrome: "TGPY",
      forecast: {
        base: {
          clouds: [
            { amount: "SCT", cloud_type: null, height_ft: 2000 },
            { amount: "BKN", cloud_type: "CB", height_ft: 3000 },
          ],
          visibility_m: 9999,
          weather: ["-SHRA"],
          wind_direction_deg: 90,
          wind_speed_kt: 12,
        },
        changes: [],
      },
      valid_from: "2026-12-17T12:00:00.000Z",
      valid_to: "2026-12-18T12:00:00.000Z",
    });
  });

  it("refuses a new TAF that is not a routine window", () => {
    const r = validateTafForm(
      { ...GOOD, validFrom: "2026-12-17T13:00", validTo: "2026-12-18T13:00" },
      { kind: "new" },
      NOW
    );
    expect(r.payload).toBeUndefined();
    expect(r.errors.validFrom).toMatch(RE_START);
  });

  it("does not apply the routine rule to an amendment, but keeps its end", () => {
    const original = taf({ status: "issued" });
    const amd = {
      ...GOOD,
      validFrom: "2026-12-17T14:00",
      validTo: "2026-12-18T12:00",
    };
    expect(
      validateTafForm(amd, { kind: "amend", original }, NOW).payload
    ).toBeDefined();
    const moved = validateTafForm(
      { ...amd, validTo: "2026-12-18T13:00" },
      { kind: "amend", original },
      NOW
    );
    expect(moved.errors.validTo).toBeTruthy();
  });

  it("needs a wind, and a visibility or CAVOK, in the base group", () => {
    const r = validateTafForm(
      { ...GOOD, base: { ...GOOD.base, speed: "", direction: "090" } },
      { kind: "new" },
      NOW
    );
    expect(r.errors.base?.speed).toMatch(RE_WIND);
    const v = validateTafForm(
      { ...GOOD, base: { ...GOOD.base, visibility: "" } },
      { kind: "new" },
      NOW
    );
    expect(v.errors.base?.visibility).toBeTruthy();
  });

  it("CAVOK excludes visibility, weather and cloud", () => {
    const r = validateTafForm(
      { ...GOOD, base: { ...GOOD.base, cavok: true } },
      { kind: "new" },
      NOW
    );
    expect(r.errors.base?.cavok).toMatch(RE_CAVOK);
    const ok = validateTafForm(
      {
        ...GOOD,
        base: { ...EMPTY_TAF_FORM.base, cavok: true, speed: "5" },
      },
      { kind: "new" },
      NOW
    );
    expect(ok.errors).toEqual({});
  });

  it("refuses a gust lighter than the wind and a bad weather code", () => {
    const r = validateTafForm(
      { ...GOOD, base: { ...GOOD.base, gust: "8", weather: "r4in" } },
      { kind: "new" },
      NOW
    );
    expect(r.errors.base?.gust).toBeTruthy();
    expect(r.errors.base?.weather).toBeTruthy();
  });

  it("does not send new forecast values while the rules are off", () => {
    const base = { ...GOOD.base, clouds: "VV002" };
    const mode = { kind: "new" } as const;
    expect(
      validateTafForm({ ...GOOD, base }, mode, NOW).payload
    ).toBeUndefined();
    const changes = [
      {
        ...GOOD.base,
        indicator: "PROB30 TEMPO",
        fromTime: "2026-12-17T14:00",
        toTime: "2026-12-17T16:00",
      },
    ];
    expect(
      validateTafForm({ ...GOOD, changes }, mode, NOW).payload
    ).toBeUndefined();
    expect(
      validateTafForm({ ...GOOD, changes }, mode, NOW, true).payload?.forecast
        .changes
    ).toMatchObject([{ indicator: "PROB30 TEMPO" }]);
    expect(
      validateTafForm(GOOD, mode, NOW).payload?.forecast.base
    ).not.toHaveProperty("vertical_visibility_ft");
  });

  it("saves a calm legacy draft with direction 090", () => {
    const base = { ...GOOD.base, speed: "0" };
    expect(
      validateTafForm({ ...GOOD, base }, { kind: "new" }, NOW).payload?.forecast
        .base
    ).toMatchObject({ wind_direction_deg: 90, wind_speed_kt: 0 });
  });

  it("sends a vertical visibility and shows it again", () => {
    const base = { ...GOOD.base, clouds: "VV002", visibility: "0300" };
    const r = validateTafForm({ ...GOOD, base }, { kind: "new" }, NOW, true);
    expect(r.payload?.forecast.base).toMatchObject({
      clouds: [],
      vertical_visibility_ft: 200,
    });
    const stored = taf({ forecast: r.payload?.forecast as never });
    expect(valuesFromTaf(stored).base.clouds).toBe("VV002");
  });

  it("lets a change group with a gust and no speed be saved for correction", () => {
    const changes = [
      {
        ...GOOD.base,
        direction: "",
        fromTime: "2026-12-17T14:00",
        gust: "30",
        indicator: "TEMPO",
        speed: "",
        toTime: "2026-12-17T16:00",
      },
    ];
    const r = validateTafForm({ ...GOOD, changes }, { kind: "new" }, NOW, true);
    expect(r.payload?.forecast.changes?.[0]?.gust_kt).toBe(30);
  });

  it.each([
    ["080", ""],
    ["", "20"],
    ["360", ""],
  ])(
    "lets a calm draft with direction %j and gust %j be saved for correction",
    (direction, gust) => {
      const base = { ...GOOD.base, direction, gust, speed: "0" };
      const r = validateTafForm({ ...GOOD, base }, { kind: "new" }, NOW, true);
      expect(r.payload?.forecast.base.wind_speed_kt).toBe(0);
    }
  );

  it.each(["", "000"])("takes a calm wind with direction %j", (direction) => {
    const base = { ...GOOD.base, direction, gust: "", speed: "0" };
    const r = validateTafForm({ ...GOOD, base }, { kind: "new" }, NOW);
    expect(r.errors.base).toBeUndefined();
  });

  it("accepts and refuses the weather groups the API does", () => {
    const weatherError = (weather: string) =>
      validateTafForm(
        { ...GOOD, base: { ...GOOD.base, weather } },
        { kind: "new" },
        NOW
      ).errors.base?.weather;
    // The same lists as in the API's tests/aviationmet/test_taf.py.
    const good =
      "-RA SHRA +TSRA -TSRAGR TS VCSH VCTS BR HZ FG BCFG MIFG DZ RADZ NSW NSC SQ FC";
    for (const code of good.split(" ")) {
      expect(weatherError(code), code).toBeUndefined();
    }
    const bad = "CNL NIL RAIN TEMPO VC SH -SH VCFZ MI -NSW - TSRAGRSNGS";
    for (const code of bad.split(" ")) {
      expect(weatherError(code), code).toBeTruthy();
    }
  });

  it("checks change groups lie inside the validity", () => {
    const r = validateTafForm(
      {
        ...GOOD,
        changes: [
          {
            ...EMPTY_TAF_FORM.base,
            fromTime: "2026-12-19T00:00",
            indicator: "TEMPO",
            speed: "20",
            toTime: "2026-12-19T02:00",
          },
        ],
      },
      { kind: "new" },
      NOW
    );
    expect(r.errors.changes?.[0]?.fromTime).toMatch(RE_INSIDE);
  });

  it("asks for whole hours, except for FM", () => {
    const at = (indicator: string, fromTime: string, toTime: string) =>
      validateTafForm(
        {
          ...GOOD,
          changes: [
            {
              ...EMPTY_TAF_FORM.base,
              fromTime,
              indicator,
              speed: "20",
              toTime,
            },
          ],
        },
        { kind: "new" },
        NOW
      ).errors.changes?.[0]?.fromTime;
    expect(at("TEMPO", "2026-12-17T15:10", "2026-12-17T16:00")).toMatch(
      RE_WHOLE_HOURS
    );
    expect(at("TEMPO", "2026-12-17T15:00", "2026-12-17T15:40")).toMatch(
      RE_WHOLE_HOURS
    );
    expect(at("TEMPO", "2026-12-17T15:00", "2026-12-17T16:00")).toBeUndefined();
    expect(at("FM", "2026-12-17T15:10", "")).toBeUndefined();
    // At the end of the TAF it would change nothing.
    expect(at("FM", GOOD.validTo, "")).toMatch(RE_INSIDE);
  });

  it("lets a group begin in the hour an amendment begins", () => {
    const original = taf({
      valid_from: "2026-12-17T12:00:00Z",
      valid_to: "2026-12-18T12:00:00Z",
    });
    const at = (fromTime: string) =>
      validateTafForm(
        {
          ...GOOD,
          changes: [
            {
              ...EMPTY_TAF_FORM.base,
              fromTime,
              indicator: "TEMPO",
              speed: "20",
              toTime: "2026-12-17T16:00",
            },
          ],
          validFrom: "2026-12-17T14:37",
          validTo: "2026-12-18T12:00",
        },
        { kind: "amend", original },
        NOW
      ).errors;
    expect(at("2026-12-17T14:00")).toEqual({});
    expect(at("2026-12-17T13:00").changes?.[0]?.fromTime).toMatch(RE_INSIDE);
  });

  it("FM takes no end time, others need one", () => {
    const change = {
      ...EMPTY_TAF_FORM.base,
      fromTime: "2026-12-17T15:00",
      speed: "20",
    };
    const fm = validateTafForm(
      {
        ...GOOD,
        changes: [{ ...change, indicator: "FM", toTime: "2026-12-17T16:00" }],
      },
      { kind: "new" },
      NOW
    );
    expect(fm.errors.changes?.[0]?.toTime).toBeTruthy();
    const becmg = validateTafForm(
      { ...GOOD, changes: [{ ...change, indicator: "BECMG", toTime: "" }] },
      { kind: "new" },
      NOW
    );
    expect(becmg.errors.changes?.[0]?.toTime).toBeTruthy();
    const okFm = validateTafForm(
      { ...GOOD, changes: [{ ...change, indicator: "FM", toTime: "" }] },
      { kind: "new" },
      NOW
    );
    expect(okFm.payload?.forecast.changes?.[0]).toMatchObject({
      indicator: "FM",
      to_time: null,
    });
  });

  it("refuses a start more than 24 hours ahead", () => {
    const r = validateTafForm(
      { ...GOOD, validFrom: "2026-12-19T00:00", validTo: "2026-12-20T00:00" },
      { kind: "new" },
      NOW
    );
    expect(r.errors.validFrom).toBeTruthy();
  });
});

describe("parseClouds", () => {
  it("reads coded layers", () => {
    expect(parseClouds("FEW015, BKN020TCU")).toEqual({
      layers: [
        { amount: "FEW", cloud_type: null, height_ft: 1500 },
        { amount: "BKN", cloud_type: "TCU", height_ft: 2000 },
      ],
    });
  });
  it("reads a vertical visibility, only alone", () => {
    expect(parseClouds("vv002")).toEqual({
      layers: [],
      verticalVisibility: 200,
    });
    expect(parseClouds("VV002 BKN010").error).toContain("instead of cloud");
    expect(parseClouds("VV2").error).toContain("not a cloud group");
  });

  it("names the group it cannot read", () => {
    expect(parseClouds("BKN20")).toEqual({
      error: expect.stringMatching(RE_BKN20),
    });
    expect(parseClouds("")).toEqual({ layers: [] });
    expect(parseClouds("FEW010 FEW020 FEW030 FEW040 FEW050")).toHaveProperty(
      "error"
    );
  });
});

describe("rules", () => {
  it("the drafter cannot check; another person can", () => {
    expect(checkRule(taf(), "alice", NOW).allowed).toBe(false);
    expect(checkRule(taf(), "bob", NOW).allowed).toBe(true);
    expect(checkRule(taf(), null, NOW).allowed).toBe(false);
    expect(checkRule(taf({ status: "checked" }), "bob", NOW).allowed).toBe(
      false
    );
  });
  it("a TAF that has ended cannot be checked or issued", () => {
    const old = taf({ valid_to: "2026-12-17T08:00:00Z" });
    expect(checkRule(old, "bob", NOW).allowed).toBe(false);
    expect(issueRule({ ...old, status: "checked" }, "carol", NOW).allowed).toBe(
      false
    );
  });
  it("the checker cannot issue", () => {
    const checked = taf({ checked_by: "bob", status: "checked" });
    expect(issueRule(checked, "bob", NOW).allowed).toBe(false);
    expect(issueRule(checked, "carol", NOW).allowed).toBe(true);
    expect(issueRule(taf(), "carol", NOW).reason).toBeTruthy();
  });
  it("lets the author check but not issue their own check while the database rule stands (setting off)", () => {
    expect(checkRule(taf(), "alice", NOW, false).allowed).toBe(true);
    const checked = taf({ checked_by: "bob", status: "checked" });
    const own = issueRule(checked, "bob", NOW, false);
    expect(own.allowed).toBe(false);
    expect(own.reason).toContain("not available yet");
    expect(issueRule(checked, "carol", NOW, false).allowed).toBe(true);
    expect(issueRule(taf(), "alice", NOW, false).reason).toBe(
      "Check it first."
    );
  });
  it("only the drafter discards, and a checked TAF only when it is overtaken", () => {
    expect(canDiscard(taf(), "alice")).toBe(true);
    expect(canDiscard(taf(), "bob")).toBe(false);
    const checked = taf({ status: "checked" });
    // Undefined: the API of before a release does not say it.
    expect(canDiscard(checked, "alice")).toBe(false);
    expect(canDiscard({ ...checked, overtaken: false }, "alice")).toBe(false);
    expect(canDiscard({ ...checked, overtaken: true }, "alice")).toBe(true);
    expect(canDiscard({ ...checked, overtaken: true }, "bob")).toBe(false);
    expect(canDiscard({ ...checked, overtaken: true }, null)).toBe(false);
    const issued = { ...taf({ status: "issued" }), overtaken: true };
    expect(canDiscard(issued, "alice")).toBe(false);
  });

  it("a coding error stops the check and the issue, and frees the discard", () => {
    const draft = taf({ stopped: true });
    expect(checkRule(draft, "bob", NOW).allowed).toBe(false);
    const checked = taf({
      checked_by: "bob",
      status: "checked",
      stopped: true,
    });
    expect(issueRule(checked, "carol", NOW).reason).toContain("found an error");
    expect(canDiscard(checked, checked.drafted_by)).toBe(true);
    expect(canDiscard(checked, "carol")).toBe(false);
  });

  it("a TAF is not issued before its time", () => {
    const at = NOW.getTime();
    const from = (ms: number) =>
      taf({
        checked_by: "bob",
        issue_from: new Date(at + ms).toISOString(),
        status: "checked",
      });
    expect(issueRule(from(60_000), "carol", NOW).reason).toContain(
      "can be issued from"
    );
    expect(issueRule(from(0), "carol", NOW).allowed).toBe(true);
  });

  it("amend and cancel follow the place the API gives", () => {
    const rules = (over: Partial<TafPublic>) => {
      const one = taf(over);
      const places = placesIn([one], [], NOW.getTime(), NOW);
      return [amendRule(one, places), cancelRule(one, places)];
    };
    expect(rules({ place: "in_force", status: "issued" })).toEqual([
      true,
      true,
    ]);
    expect(rules({ place: "next", status: "issued" })).toEqual([true, true]);
    expect(rules({ place: "cancelled", status: "cancelled" })).toEqual([
      true,
      false,
    ]);
    for (const over of [
      { place: "replaced", status: "issued" },
      { status: "issued" },
      { status: "cancelled" },
      { status: "draft" },
      // Its status has moved on since the lists were read.
      { place: "in_force", status: "superseded" },
      { place: "in_force", status: "cancelled" },
    ] as const) {
      expect(rules(over)).toEqual([false, false]);
    }
  });
});

describe("tafAccess", () => {
  it("maps each action to its own key; unknown shows nothing", () => {
    expect(tafAccess(undefined)).toEqual({
      canAmend: false,
      canCancel: false,
      canCheck: false,
      canIssue: false,
      canManage: false,
      canRead: false,
      canWrite: false,
    });
    expect(
      tafAccess(["aviationmet.tafs.read", "aviationmet.tafs.check"])
    ).toMatchObject({ canCheck: true, canIssue: false, canRead: true });
    expect(tafAccess(["AVIATIONMET.TAFS.AMEND"]).canAmend).toBe(true);
  });
});

describe("display", () => {
  it("states the lead time and flags a late issue", () => {
    expect(leadTimeText(120)).toBe("issued 2 h 00 min before validity");
    expect(leadTimeText(-15)).toMatch(RE_LATE);
    expect(leadTimeText(null)).toBe("");
  });
  it("does not call an amendment late: it begins when it is drafted", () => {
    const late = { lead_time_minutes: -1 };
    expect(issuedLeadText(taf({ ...late, message_type: "AMD" }))).toBe("");
    expect(issuedLeadText(taf({ ...late, message_type: "TAF" }))).toMatch(
      RE_LATE
    );
    expect(
      issuedLeadText(taf({ lead_time_minutes: 90, message_type: "AMD" }))
    ).toBe("issued 1 h 30 min before validity");
  });
  it("names what an amendment changed in the words of the form", () => {
    expect(changedText({ changed: ["valid_from", "changes"] })).toBe(
      "Start of validity, change groups"
    );
    expect(changedText({ changed: [] })).toBe("Nothing");
  });
  it("sorts a TAF into one section", () => {
    const section = (over: Partial<TafPublic>) => {
      const one = taf(over);
      return sectionOf(one, NOW, placesIn([one], [], NOW.getTime(), NOW));
    };
    expect(section({})).toBe("waiting");
    expect(section({ status: "checked" })).toBe("waiting");
    expect(section({ valid_to: "2026-12-17T08:00:00Z" })).toBe("recent");
    expect(section({ place: "in_force", status: "issued" })).toBe("issued");
    expect(section({ place: "next", status: "issued" })).toBe("upcoming");
    expect(section({ place: "cancelled", status: "cancelled" })).toBe("recent");
    expect(section({ status: "issued" })).toBe("recent");
    expect(section({ status: "superseded" })).toBe("recent");
    expect(
      sectionOf(taf({ place: "in_force", status: "issued" }), NOW, null)
    ).toBe("recent");
  });
  it("names a replaced TAF", () => {
    const one = taf({ status: "issued" });
    expect(statusLabel(one, NOW, "replaced")).toBe("Replaced by a later TAF");
    expect(statusLabel(one, NOW, "in_force")).toBe("Issued");
    expect(statusLabel(one, NOW)).toBe("Issued");
  });
});

describe("a TAF that is open while something happens to it", () => {
  const shown = taf({ place: "in_force", status: "issued" });

  it("is read again when its status or place is another one", () => {
    expect(hasMoved(shown, { ...shown })).toBe(false);
    expect(hasMoved(shown, { ...shown, place: "replaced" })).toBe(true);
    expect(hasMoved(shown, { ...shown, status: "superseded" })).toBe(true);
    // Its text and people are not looked at: the status changes with them.
    expect(hasMoved(shown, { ...shown, revision: 9 })).toBe(false);
  });
  it("is read again when it is on no list and should be", () => {
    for (const place of ["in_force", "next", "cancelled"] as const) {
      expect(hasMoved({ ...shown, place }, undefined)).toBe(true);
    }
    expect(hasMoved({ ...shown, place: "replaced" }, undefined)).toBe(false);
    expect(hasMoved(taf(), undefined)).toBe(false);
  });
  it("takes a place the API does not send for none", () => {
    const { place: _place, ...older } = taf();
    expect(hasMoved(older as TafPublic, taf())).toBe(false);
    expect(hasMoved(taf(), older as TafPublic)).toBe(false);
  });
  it("says why it cannot be amended or cancelled", () => {
    const why = (over: Partial<TafPublic>) => {
      const one = taf({ status: "issued", ...over });
      return notStandingReason(one, placesIn([one], [], NOW.getTime(), NOW));
    };
    expect(why({ place: "replaced" })).toBe("A later TAF replaced this one.");
    expect(why({ status: "superseded" })).toBe(
      "A later TAF replaced this one."
    );
    expect(why({ place: "cancelled" })).toBe("This TAF was cancelled.");
    expect(why({ status: "cancelled" })).toBe("This TAF was cancelled.");
    expect(why({})).toBe("This TAF is no longer in force.");
    expect(notStandingReason(shown, null)).toBe(
      "We cannot tell which TAF is in force."
    );
  });
});

describe("placesIn", () => {
  const running = taf({ id: "running", place: "in_force", status: "issued" });
  const read = NOW.getTime();
  const later = (seconds: number) => new Date(read + seconds * 1000);

  it("takes what counts from one reading only", () => {
    // The other lists were read a moment earlier, when another TAF was in force.
    const before = taf({ id: "before", place: "in_force", status: "issued" });
    const old = taf({ id: "old", place: "replaced", status: "issued" });
    const same = taf({ id: "running", place: "replaced", status: "issued" });
    const places = placesIn([running], [before, old, same], read, NOW);
    expect(Object.fromEntries(places ?? [])).toEqual({
      old: "replaced",
      running: "in_force",
    });
  });
  it("does not know them two minutes after the reading", () => {
    expect(placesIn([running], [], read, later(120))?.size).toBe(1);
    expect(placesIn([running], [], read, later(121))).toBeNull();
  });
  it("does not know them while the API does not say them", () => {
    const { place: _place, ...older } = running;
    expect(placesIn([running, older as TafPublic], [], read, NOW)).toBeNull();
    expect(placesIn([], [], read, NOW)?.size).toBe(0);
  });
});

describe("tafActionError", () => {
  const refusal = (status: number, detail?: string) => ({
    data: detail === undefined ? {} : { detail },
    status,
  });
  it("shows the API's own 403 message, whatever the rule", () => {
    expect(
      tafActionError(
        refusal(403, "A TAF must be checked by someone who did not draft it")
      )
    ).toBe("A TAF must be checked by someone who did not draft it");
    expect(
      tafActionError(refusal(403, "Missing permission aviationmet.tafs.issue"))
    ).toBe("Missing permission aviationmet.tafs.issue");
  });
  it("does not blame the two-person rule when the API gave no reason", () => {
    expect(tafActionError(refusal(403))).toBe(
      "You are not allowed to do that."
    );
  });
});
