import { describe, expect, it } from "vitest";
import {
  contactText,
  deviceState,
  EXPIRY_CHOICES,
  grenadaTime,
  parsePairingFields,
  parseRowId,
} from "@/lib/push-agents";

const NOW = new Date("2026-12-21T18:30:00.000Z");

const heard = (last: string) => ({
  created_at: "2026-12-01T12:00:00Z",
  expires_at: "2027-12-01T12:00:00Z",
  last_heartbeat_at: last,
  revoked_at: null,
});

function fields(label: string, minutes: string) {
  const data = new FormData();
  data.set("label", label);
  data.set("minutes", minutes);
  return parsePairingFields(data);
}

describe("the fifteen minute limit", () => {
  it("is still in contact at exactly fifteen minutes", () => {
    const row = heard("2026-12-21T18:15:00.000Z");
    expect(deviceState(row, NOW)).toBe("online");
    expect(contactText(row, NOW)).toBe("Last contact 15 minutes ago");
  });

  it("is lost a millisecond later", () => {
    const row = heard("2026-12-21T18:14:59.999Z");
    expect(deviceState(row, NOW)).toBe("lost");
    expect(contactText(row, NOW)).toBe("No contact since 14:14");
  });
});

describe("times", () => {
  // Grenada is four hours behind UTC all year: its day starts at 04:00 UTC.
  it("changes day at midnight in Grenada, not in UTC", () => {
    const evening = new Date("2026-12-22T03:59:00.000Z");
    expect(grenadaTime("2026-12-21T04:00:00.000Z", evening)).toBe("00:00");
    expect(grenadaTime("2026-12-21T03:59:00.000Z", evening)).toBe(
      "20 December 2026, 23:59"
    );
    const midnight = new Date("2026-12-22T04:00:00.000Z");
    expect(grenadaTime("2026-12-22T03:59:00.000Z", midnight)).toBe(
      "21 December 2026, 23:59"
    );
  });

  it("reads a contact time in the future as just now", () => {
    const row = heard("2026-12-21T18:32:00.000Z");
    expect(deviceState(row, NOW)).toBe("online");
    expect(contactText(row, NOW)).toBe("Last contact less than a minute ago");
  });
});

describe("parsePairingFields", () => {
  it("takes a label of 1 to 120 characters, trimmed", () => {
    expect(fields(" a ", "60")).toEqual({ ok: true, label: "a", minutes: 60 });
    expect(fields("a".repeat(120), "60").ok).toBe(true);
    expect(fields("a".repeat(121), "60").ok).toBe(false);
    expect(fields("   ", "60").ok).toBe(false);
  });

  it("takes only the offered times, at most 24 hours", () => {
    expect(Math.max(...EXPIRY_CHOICES.map((c) => c.minutes))).toBe(1440);
    expect(fields("a", "1440").ok).toBe(true);
    for (const minutes of ["59", "1441", "2880", "", "x"]) {
      expect(fields("a", minutes).ok).toBe(false);
    }
  });
});

describe("parseRowId", () => {
  it("takes an id and nothing that could change a path", () => {
    expect(parseRowId("dev_0123456789abcdef")).toBe("dev_0123456789abcdef");
    expect(parseRowId("a".repeat(100))).toBe("a".repeat(100));
    for (const bad of ["", "a".repeat(101), "../x", "a/b", "a b", "a?b"]) {
      expect(parseRowId(bad)).toBeUndefined();
    }
  });
});
