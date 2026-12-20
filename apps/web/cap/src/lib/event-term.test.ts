import type { CapEventIconsPublic } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import { eventTermFor } from "@/lib/event-term";

const FLOOD = {
  code: "OET-042",
  event: "flash flood warning",
  icon: null,
  term: "flash flood",
};
const OTHER = { code: "OET-000", event: "", icon: null, term: "other event" };
const CATALOGUE = {
  credit: "Source: OCHA",
  credit_url: "https://example.org/credit",
  enabled: true,
  fallback: OTHER,
  items: [FLOOD],
} as unknown as CapEventIconsPublic;

describe("eventTermFor", () => {
  it("finds the term of a listed event whatever its case or padding", () => {
    expect(eventTermFor(CATALOGUE, "  Flash Flood Warning ")).toBe(FLOOD);
  });

  it("gives an unlisted event the other-event term, never blank", () => {
    expect(eventTermFor(CATALOGUE, "Sargassum landfall")?.term).toBe(
      "other event"
    );
  });

  it("gives nothing without an event", () => {
    expect(eventTermFor(CATALOGUE, "   ")).toBeNull();
  });

  it("gives nothing while the flag is off or the catalogue is unread", () => {
    expect(eventTermFor(null, "Flash Flood Warning")).toBeNull();
    expect(
      eventTermFor({ ...CATALOGUE, enabled: false }, "Flash Flood Warning")
    ).toBeNull();
  });
});
