import { describe, expect, it } from "vitest";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";
import {
  BOARD_STAGES,
  boardSections,
  cardSeverity,
  channelChips,
  ENDED_LIMIT,
  endedAlerts,
} from "./board";

describe("endedAlerts", () => {
  it("merges expired and cancelled, newest first, capped", () => {
    const old = deskAlert({
      id: "id-old",
      lifecycle_state: "EXPIRED",
      expired_at: "2026-12-01T00:00:00Z",
    });
    const recent = deskAlert({
      id: "id-recent",
      lifecycle_state: "CANCELLED",
      expired_at: null,
      updated_at: "2026-12-18T00:00:00Z",
    });
    expect(endedAlerts([[old], [recent]]).map((a) => a.id)).toEqual([
      "id-recent",
      "id-old",
    ]);
    const many = Array.from({ length: ENDED_LIMIT + 5 }, (_, i) =>
      deskAlert({ id: `id-${i}`, lifecycle_state: "EXPIRED" })
    );
    expect(endedAlerts([many])).toHaveLength(ENDED_LIMIT);
  });
});

describe("boardSections", () => {
  it("builds one section per stage, keyed by its first state", () => {
    const draft = deskAlert({ id: "d" });
    const sections = boardSections(
      [[[draft]], [[]], [[]], [[]], [[], []]],
      NOW
    );
    expect(sections.map((s) => s.state)).toEqual([
      "DRAFT",
      "SUBMITTED",
      "APPROVED",
      "PUBLISHED",
      "EXPIRED",
    ]);
    expect(sections[0]?.alerts).toEqual([draft]);
    expect(sections[4]?.title).toBe("Ended");
    expect(BOARD_STAGES).toHaveLength(5);
  });

  it("keeps an empty stage with its empty message", () => {
    const sections = boardSections([], NOW);
    expect(sections[0]).toMatchObject({ alerts: [], empty: "No drafts." });
  });
});

const NOW_ISO = "2026-12-22T12:00:00Z";
const NOW = Date.parse(NOW_ISO);

/** A published Cancel message: no information block, one reference. */
function cancelOf(identifier: string, id = "id-cancel") {
  return deskAlert({
    id,
    identifier: "cancel-of-",
    info: [],
    lifecycle_state: "PUBLISHED",
    msg_type: "Cancel",
    references: [
      { identifier, sender: "meteorology@gaa.gd", sent: NOW_ISO },
    ] as never,
    sent: "2026-12-21T14:00:00Z",
  });
}

describe("Cancel messages on the board", () => {
  const cancelled = deskAlert({
    id: "id-warning",
    identifier: "gms-rain",
    lifecycle_state: "CANCELLED",
  });

  it("are never in effect, and the warning they cancel says when and links to them", () => {
    const sections = boardSections(
      [[[]], [[]], [[]], [[cancelOf("gms-rain")]], [[], [cancelled]]],
      NOW
    );
    expect(sections[3]?.alerts).toEqual([]);
    expect(sections[4]?.alerts).toEqual([cancelled]);
    expect(sections[4]?.marks?.["id-warning"]).toEqual({
      cancelled: { at: "2026-12-21T14:00:00Z", messageId: "id-cancel" },
    });
  });

  it("mark only the warning they withdrew, not the earlier messages they also name", () => {
    const replaced = deskAlert({
      id: "id-first",
      identifier: "gms-first",
      lifecycle_state: "EXPIRED",
    });
    const cancel = {
      ...cancelOf("gms-rain"),
      references: ["gms-rain", "gms-first"].map((identifier) => ({
        identifier,
        sender: "meteorology@gaa.gd",
        sent: NOW_ISO,
      })) as never,
    };
    const sections = boardSections(
      [[[]], [[]], [[]], [[cancel]], [[replaced], [cancelled]]],
      NOW
    );
    expect(sections[4]?.marks?.["id-warning"]).toHaveProperty("cancelled");
    expect(sections[4]?.marks?.["id-first"]).toBeUndefined();
  });

  it("go under Ended, marked as such, when no ended warning matches", () => {
    const orphan = cancelOf("not-here");
    const sections = boardSections(
      [[[]], [[]], [[]], [[orphan]], [[], []]],
      NOW
    );
    expect(sections[3]?.alerts).toEqual([]);
    expect(sections[4]?.alerts).toEqual([orphan]);
    expect(sections[4]?.marks?.["id-cancel"]).toEqual({ loneCancel: true });
  });
});

describe("alerts awaiting review that are older than the lists", () => {
  const ended = deskAlert({
    expired_at: "2026-10-01T00:00:00Z",
    id: "id-old",
    identifier: "gms-old",
    lifecycle_state: "CANCELLED",
    review_pending: true,
  });
  const cancel = { ...cancelOf("gms-old"), review_pending: true };

  it("have a card outside the cap, once each", () => {
    const newest = Array.from({ length: ENDED_LIMIT }, (_, n) =>
      deskAlert({
        expired_at: "2026-12-20T00:00:00Z",
        id: `id-${n}`,
        identifier: `gms-${n}`,
        lifecycle_state: "EXPIRED",
      })
    );
    for (const published of [[], [cancel]]) {
      const section = boardSections(
        [[[]], [[]], [[]], [published], [newest, []]],
        NOW,
        undefined,
        [cancel, ended]
      )[4];
      expect(section?.alerts.map((a) => a.id)).toEqual([
        ...newest.map((a) => a.id),
        "id-cancel",
        "id-old",
      ]);
      expect(section?.marks?.["id-cancel"]).toEqual({ awaitingReview: true });
    }
  });

  it("leave out a Cancel message that is approved but not published", () => {
    const approved = {
      ...cancel,
      lifecycle_state: "APPROVED" as const,
      published_at: null,
    };
    const inForce = deskAlert({
      id: "id-live",
      identifier: "gms-old",
      lifecycle_state: "PUBLISHED",
    });
    // In the list of its stage, or older than that list: one card under Approved.
    for (const list of [[approved], []]) {
      const sections = boardSections(
        [[[]], [[]], [list], [[inForce]], [[], []]],
        NOW,
        undefined,
        [approved]
      );
      expect(sections[2]?.alerts).toEqual([approved]);
      expect(sections[4]?.alerts).toEqual([]);
      expect(sections[4]?.marks).toEqual({});
    }
  });

  it("leave the other stages alone", () => {
    const draft = deskAlert({ id: "id-draft", review_pending: true });
    const sections = boardSections([], NOW, undefined, [draft]);
    expect(sections.flatMap((s) => s.alerts)).toEqual([]);
  });
});

describe("an older API that ignores exclude_cancel", () => {
  it("never lets a full page of Cancel messages read as none in force", () => {
    const data = [cancelOf("a", "id-a"), cancelOf("b", "id-b")];
    const sections = boardSections([[[]], [[]], [[]], [data], [[], []]], NOW, {
      count: 2,
      data,
      size: 2,
    });
    expect(sections[3]?.alerts).toEqual([]);
    expect(sections[3]?.empty).toBe(
      "Not every published alert could be loaded."
    );
  });
});

describe("unpublished warnings past their end time", () => {
  const past = deskAlert({
    id: "id-past",
    info: [deskInfo({ expires: "2026-12-21T12:00:00Z" })],
  });
  const current = deskAlert({
    id: "id-current",
    info: [deskInfo({ expires: "2026-12-23T12:00:00Z" })],
  });
  const open = deskAlert({
    id: "id-open",
    info: [deskInfo({ expires: null })],
  });

  it("are marked and sorted last in drafts, submitted and approved", () => {
    const sections = boardSections(
      [[[past, current, open]], [[past]], [[past]], [[]], [[], []]],
      NOW
    );
    expect(sections[0]?.alerts.map((a) => a.id)).toEqual([
      "id-current",
      "id-open",
      "id-past",
    ]);
    for (const index of [0, 1, 2]) {
      expect(sections[index]?.marks?.["id-past"]).toEqual({ expired: true });
    }
    expect(sections[0]?.marks?.["id-current"]).toBeUndefined();
  });
});

describe("published warnings with no part in effect", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const early = { effective: "2026-12-24T08:00:00Z" };
  const over = { ...early, expires: "2026-12-24T11:00:00Z" };
  const running = { ...early, expires: "2026-12-24T18:00:00Z" };
  const later = {
    effective: "2026-12-24T15:00:00Z",
    expires: "2026-12-24T18:00:00Z",
  };

  function marksOf(parts: Parameters<typeof deskInfo>[0][]) {
    const alert = deskAlert({
      id: "w",
      info: parts.map((part) => deskInfo(part)),
      lifecycle_state: "PUBLISHED",
    });
    const sections = boardSections(
      [[[]], [[]], [[]], [[alert]], [[], []]],
      now
    );
    return sections[3]?.marks;
  }

  it("say when the next part starts", () => {
    expect(marksOf([later])).toEqual({ w: { startsAt: later.effective } });
    expect(marksOf([over, later])).toEqual({
      w: { startsAt: later.effective },
    });
  });

  it("do not count an All Clear as a part in effect", () => {
    const clear = { ...running, response_types: ["AllClear" as const] };
    expect(marksOf([clear, later])).toEqual({
      w: { startsAt: later.effective },
    });
    expect(marksOf([clear])).toEqual({});
  });

  it("say when an All Clear that is still to start begins", () => {
    const clear = { ...later, response_types: ["AllClear" as const] };
    expect(marksOf([clear])).toEqual({ w: { startsAt: later.effective } });
  });

  it("carry no mark while a part is in effect", () => {
    expect(marksOf([running, later])).toEqual({});
  });
});

describe("delivery job chip", () => {
  const job = (status: string, at: string, extra = {}) => ({
    created_at: at,
    kind: "publish.email",
    status,
    updated_at: at,
    ...extra,
  });

  it("says since when, which channel failed last, and links to that alert", () => {
    const [chip] = channelChips(
      {
        job_events: [
          job("SUCCEEDED", "2026-12-01T09:00:00"),
          job("FAILED", "2026-12-21T14:00:00", { alert_id: "abc" }),
          job("FAILED", "2026-12-20T14:00:00", { kind: "publish.push" }),
        ],
      },
      NOW
    );
    expect(chip).toEqual({
      href: "/desk/alerts/abc",
      label:
        "Delivery jobs: 2 of the last 3 failed, jobs since 1 Dec 2026. Newest failure: Email, 21 Dec 2026, 10:00 AST",
      tone: "bad",
    });
  });

  it("is not coloured as a present problem after seven days", () => {
    const [chip] = channelChips(
      { job_events: [job("FAILED", "2026-12-14T12:00:00")] },
      NOW
    );
    expect(chip?.tone).toBe("neutral");
    expect(chip?.href).toBe("/desk/integrations");
  });
});

describe("cardSeverity", () => {
  it("prints the issued colour with its words", () => {
    const alert = deskAlert({
      info: [deskInfo({ severity: "Severe" })],
    });
    expect(cardSeverity(alert)).toEqual({
      level: "be-prepared",
      words: "Orange · Be prepared",
    });
  });

  it("says severity is not stated rather than claiming a colour", () => {
    const alert = deskAlert({ info: [deskInfo({ severity: "Unknown" })] });
    expect(cardSeverity(alert)).toEqual({
      level: "not-stated",
      words: "Severity not stated",
    });
    expect(cardSeverity(deskAlert({ info: [] })).level).toBe("not-stated");
  });

  it("does not name a part that is over beside an All Clear", () => {
    const now = new Date("2026-11-01T18:00:00Z");
    const clear = deskInfo({ response_types: ["AllClear"] });
    const over = deskInfo({
      expires: "2026-11-01T17:00:00Z",
      id: "i2",
      severity: "Extreme",
    });
    const words = (...info: ReturnType<typeof deskInfo>[]) =>
      cardSeverity(deskAlert({ info }), now).words;
    expect(words(clear, over)).toBe("All clear");
    const runs = deskInfo({ id: "i3", severity: "Moderate" });
    expect(words(clear, over, runs)).toBe(
      "All clear; another part: Yellow · Be aware"
    );
  });

  it("never names the colour of an All Clear, which warns of nothing", () => {
    // The fixture's parts run until the next day.
    const now = new Date("2026-11-01T18:00:00Z");
    const clear = deskInfo({ response_types: ["AllClear"] });
    expect(cardSeverity(deskAlert({ info: [clear] }))).toEqual({
      level: "all-clear",
      words: "All clear",
    });
    const warns = deskInfo({ id: "i2", severity: "Severe" });
    expect(cardSeverity(deskAlert({ info: [clear, warns] }), now)).toEqual({
      level: "be-prepared",
      words: "All clear; another part: Orange · Be prepared",
    });
    expect(cardSeverity(deskAlert({ info: [warns, clear] })).words).toBe(
      "Orange · Be prepared"
    );
  });
});

describe("channelChips", () => {
  it("reports webhook status and failed jobs in words", () => {
    const chips = channelChips(
      {
        job_events: [{ status: "FAILED" }, { status: "SUCCEEDED" }],
        webhooks: [
          { name: "Radio", status: "ACTIVE" },
          { name: "Old", status: "INACTIVE" },
          { name: "Broken", status: "FAILED" },
        ],
      },
      NOW
    );
    expect(chips).toEqual([
      { label: "Webhook Radio: enabled", tone: "ok" },
      { label: "Webhook Old: disabled", tone: "neutral" },
      { label: "Webhook Broken: failed", tone: "bad" },
      {
        href: "/desk/integrations",
        label: "Delivery jobs: 1 of the last 2 failed",
        tone: "bad",
      },
    ]);
  });

  it("says nothing failed only when jobs exist, and is empty with no data", () => {
    expect(
      channelChips({ job_events: [{ status: "SUCCEEDED" }] }, NOW)
    ).toEqual([
      { label: "Delivery jobs: none of the last 1 failed", tone: "ok" },
    ]);
    expect(channelChips({}, NOW)).toEqual([]);
  });
});
