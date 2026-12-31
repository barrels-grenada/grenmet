import { expect, it, vi } from "vitest";
import { liveUpdates } from "@/components/home/weather-now";

vi.mock("@/lib/cms", () => ({}));

const NOW = new Date("2026-12-23T19:00:00Z");
const post = (id: string, publishedAt: string | null, expiresAt?: string) => ({
  expiresAt: expiresAt ?? null,
  id,
  kind: "update",
  publishedAt,
});

it("counts a post without an end time as live for three days", () => {
  const ids = liveUpdates(
    [
      post("today", "2026-12-23T12:00:00Z"),
      post("three-days", "2026-12-20T19:00:00Z"),
      post("old", "2026-12-20T18:59:00Z"),
      post("undated", null),
    ],
    NOW
  ).map((item) => item.id);
  expect(ids).toEqual(["today", "three-days"]);
});

it("keeps an older post while its own end time has not come", () => {
  const long = post("long", "2026-12-01T12:00:00Z", "2026-12-31T12:00:00Z");
  expect(liveUpdates([long], NOW)).toEqual([long]);
});

it("shows three at most, and no other kind", () => {
  const four = ["a", "b", "c", "d"].map((id) =>
    post(id, "2026-12-23T12:00:00Z")
  );
  const video = { ...post("v", "2026-12-23T12:00:00Z"), kind: "video" };
  expect(liveUpdates([video, ...four], NOW).map((item) => item.id)).toEqual([
    "a",
    "b",
    "c",
  ]);
});
