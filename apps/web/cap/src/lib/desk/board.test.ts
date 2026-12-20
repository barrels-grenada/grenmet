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
    const sections = boardSections([[[draft]], [[]], [[]], [[]], [[], []]]);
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
    const sections = boardSections([]);
    expect(sections[0]).toMatchObject({ alerts: [], empty: "No drafts." });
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
});

describe("channelChips", () => {
  it("reports webhook status and failed jobs in words", () => {
    const chips = channelChips({
      job_events: [{ status: "FAILED" }, { status: "SUCCEEDED" }],
      webhooks: [
        { name: "Radio", status: "ACTIVE" },
        { name: "Old", status: "INACTIVE" },
        { name: "Broken", status: "FAILED" },
      ],
    });
    expect(chips).toEqual([
      { label: "Webhook Radio: enabled", tone: "ok" },
      { label: "Webhook Old: disabled", tone: "neutral" },
      { label: "Webhook Broken: failed", tone: "bad" },
      { label: "Delivery jobs: 1 of the last 2 failed", tone: "bad" },
    ]);
  });

  it("says nothing failed only when jobs exist, and is empty with no data", () => {
    expect(channelChips({ job_events: [{ status: "SUCCEEDED" }] })).toEqual([
      { label: "Delivery jobs: none of the last 1 failed", tone: "ok" },
    ]);
    expect(channelChips({})).toEqual([]);
  });
});
