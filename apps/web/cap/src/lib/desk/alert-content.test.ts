import type { CapAlertPublic, CapInfoPublic } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import { compareContent } from "@/lib/desk/alert-content";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";

const shown = deskAlert();
const [area] = deskInfo().areas ?? [];
const reference = {
  id: "r1",
  identifier: "urn:earlier",
  sender: "cap@example.com",
  sent: "2026-11-01T10:00:00Z",
  sequence: 0,
};
const resource = {
  id: "s1",
  mime_type: "image/png",
  resource_desc: "Map",
  sequence: 0,
};
const LATER = "2026-11-02T18:00:00Z";

const ALERT_CHANGES: Partial<CapAlertPublic>[] = [
  { addresses: ["ops@example.com"] },
  { codes: ["profile:other"] },
  { identifier: "urn:other" },
  { incidents: ["Storm 7"] },
  { msg_type: "Update" },
  { note: "Read this" },
  { references: [reference] },
  { restriction: "Staff only" },
  { scope: "Restricted" },
  { sender: "other@example.com" },
  { source: "Another office" },
  { status: "Exercise" },
];

const INFO_CHANGES: Partial<CapInfoPublic>[] = [
  { areas: [] },
  { audience: "Fishers" },
  { categories: ["Geo"] },
  { certainty: "Observed" },
  { contact: "other@example.com" },
  { description: "Other text." },
  { effective: LATER },
  { event: "High Surf" },
  { event_codes: [{ value: "1", value_name: "code" }] },
  { expires: LATER },
  { headline: "Another headline" },
  { instruction: "Leave now." },
  { language: "fr" },
  { onset: LATER },
  { parameters: [] },
  { resources: [resource] },
  { response_types: ["Evacuate"] },
  { sender_name: "Another office" },
  { sequence: 1 },
  { severity: "Extreme" },
  { urgency: "Immediate" },
  { web: "https://example.com" },
];

const AREA_CHANGES = [
  { altitude: 1 },
  { area_desc: "Saint George" },
  { ceiling: 2 },
  { circles: [{ lat: 12, lon: -61, radius: 1 }] },
  { geocodes: [] },
  { geometry: { coordinates: [-61, 12], type: "Point" } },
  { kind: "POLYGON" as const },
  { multipolygons: [[[[-61, 12]]]] },
  { polygons: [[[-61, 12]]] },
  { predefined_area_id: "11111111-2222-4333-8444-555555555555" },
  { sequence: 1 },
];

const rows = (changes: object[]) =>
  changes.map((change) => [Object.keys(change)[0], change] as const);

describe("comparing the saved warning with the page", () => {
  it.each(rows(ALERT_CHANGES))("sees a changed %s", (_field, change) => {
    expect(compareContent(shown, deskAlert(change))).toBe("changed");
  });

  it.each(rows(INFO_CHANGES))("sees a changed info %s", (_field, change) => {
    const saved = deskAlert({ info: [deskInfo(change)] });
    expect(compareContent(shown, saved)).toBe("changed");
  });

  it.each(rows(AREA_CHANGES))("sees a changed area %s", (_field, change) => {
    const areas = [{ ...area, ...change }] as CapInfoPublic["areas"];
    const saved = deskAlert({ info: [deskInfo({ areas })] });
    expect(compareContent(shown, saved)).toBe("changed");
  });

  it("sees a part that was added or taken away", () => {
    const two = deskAlert({ info: [deskInfo(), deskInfo({ language: "fr" })] });
    expect(compareContent(shown, two)).toBe("changed");
    expect(compareContent(two, shown)).toBe("changed");
  });

  it("does not count a field this build does not know, at any level", () => {
    const newerArea = { ...area, new_field: 1 };
    const newer = {
      ...deskAlert({
        info: [
          {
            ...deskInfo({
              areas: [newerArea] as CapInfoPublic["areas"],
              parameters: deskInfo().parameters?.map((item) => ({
                ...item,
                new_field: "x",
              })),
            }),
            new_field: ["x"],
          } as CapInfoPublic,
        ],
      }),
      new_field: "x",
    };
    expect(compareContent(shown, newer)).toBe("same");
  });

  it("does not count row ids, empty values, workflow fields or the sent time", () => {
    const saved = deskAlert({
      codes: [],
      info: [deskInfo({ id: "another", onset: null })],
      lifecycle_state: "APPROVED",
      restriction: null,
      sent: LATER,
      updated_at: LATER,
    });
    expect(compareContent(shown, saved)).toBe("same");
  });

  it("says it cannot read a value this build does not know", () => {
    const newer = deskAlert({ scope: "Elsewhere" as CapAlertPublic["scope"] });
    expect(compareContent(shown, newer)).toBe("unreadable");
  });
});
