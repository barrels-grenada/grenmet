import { describe, expect, it } from "vitest";
import {
  contactText,
  deviceState,
  EXPIRY_CHOICES,
  parsePairingFields,
  parsePushAgentId,
} from "@/lib/push-agents";

const NOW = new Date("2026-12-21T18:30:00.000Z");

const heard = (last: string) => ({
  created_at: "2026-12-01T12:00:00Z",
  expires_at: "2027-12-01T12:00:00Z",
  last_heartbeat_at: last,
  revoked_at: null,
});

function fields(label: string, minutes: string, use = "other", station = "") {
  const data = new FormData();
  data.set("use", use);
  data.set("station", station);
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

describe("parsePairingFields", () => {
  it("takes a label of 1 to 120 characters, trimmed", () => {
    expect(fields(" a ", "60")).toEqual({ ok: true, label: "a", minutes: 60 });
    expect(fields("a".repeat(120), "60").ok).toBe(true);
    expect(fields("a".repeat(121), "60").ok).toBe(false);
    expect(fields("   ", "60").ok).toBe(false);
  });

  it("needs to know what the device sends, and a station for readings", () => {
    const readings = (station: string) =>
      fields("a", "60", "station_readings", station);
    expect(fields("a", "60", "").ok).toBe(false);
    expect(readings(" AWS-1.b ")).toMatchObject({
      ok: true,
      station: "AWS-1.b",
    });
    expect(readings("a".repeat(64)).ok).toBe(true);
    for (const bad of ["", ".a", "a/b", "a b", "a".repeat(65)]) {
      expect(readings(bad).ok).toBe(false);
    }
  });

  it("takes only the offered times, at most 24 hours", () => {
    expect(Math.max(...EXPIRY_CHOICES.map((c) => c.minutes))).toBe(1440);
    expect(fields("a", "1440").ok).toBe(true);
    for (const minutes of ["59", "1441", "2880", "", "x"]) {
      expect(fields("a", minutes).ok).toBe(false);
    }
  });
});

describe("parsePushAgentId", () => {
  it("accepts device and pairing code IDs", () => {
    expect(parsePushAgentId("dev_0123456789abcdef")).toBe(
      "dev_0123456789abcdef"
    );
    expect(parsePushAgentId("pair_0123456789abcdef")).toBe(
      "pair_0123456789abcdef"
    );
    expect(parsePushAgentId("a".repeat(100))).toBe("a".repeat(100));
    for (const bad of ["", "a".repeat(101), "../x", "a/b", "a b", "a?b"]) {
      expect(parsePushAgentId(bad)).toBeUndefined();
    }
  });
});
