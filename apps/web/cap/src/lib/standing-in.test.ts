import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { describe, expect, it, vi } from "vitest";
import type { FeedResult } from "@/lib/feed-client";
import { findStandingIn } from "@/lib/standing-in";

const at = (hour: number) =>
  `2026-10-18T${String(hour).padStart(2, "0")}:00:00Z`;
const NOW = new Date(at(14));

function part(id: string, area: string, from: number, until: number) {
  return {
    areas: [{ area_desc: area }],
    effective: at(from),
    expires: at(until),
    id,
    severity: "Severe",
  };
}

function message(
  identifier: string,
  info: object[],
  top: Record<string, unknown> = {}
): CapAlertPublicView {
  return {
    identifier,
    info,
    msg_type: "Alert",
    references: [],
    ...top,
  } as unknown as CapAlertPublicView;
}

/** An Update of the first message named, published at that hour. */
const update = (
  identifier: string,
  names: string | string[],
  hour: number,
  info: object[],
  top: Record<string, unknown> = {}
) =>
  message(identifier, info, {
    msg_type: "Update",
    published_at: at(hour),
    references: [names].flat().map((name) => ({ identifier: name })),
    ...top,
  });

/** Answers for the messages that it holds; the rest do not exist. */
const reader = (...stored: CapAlertPublicView[]) =>
  vi.fn((identifier: string): Promise<FeedResult<CapAlertPublicView>> => {
    const data = stored.find((one) => one.identifier === identifier);
    return Promise.resolve(
      data
        ? { data, fetchedAt: NOW, status: "ok" }
        : { reason: "gone", status: "not-found" }
    ) as Promise<FeedResult<CapAlertPublicView>>;
  });

describe("the parts of an Update that show before their start", () => {
  it("are those for a place that had the replaced warning and has nothing else", async () => {
    const first = message("w1", [part("a", "North, South", 8, 20)], {
      expired_at: at(13),
    });
    const second = update("w2", "w1", 13, [
      part("north", "North", 12, 20),
      part("south", "South", 18, 23),
      part("east", "East", 18, 23),
    ]);
    const found = await findStandingIn([second], NOW, reader(first));
    expect([...found]).toEqual(["south"]);
  });

  it("are none in the gap between two periods", async () => {
    const first = message("w1", [part("a", "North", 4, 20)], {
      expired_at: at(8),
    });
    const second = update("w2", "w1", 8, [
      part("early", "North", 8, 10),
      part("late", "North", 18, 23),
    ]);
    expect((await findStandingIn([second], NOW, reader(first))).size).toBe(0);
  });

  it("follow a chain of Updates to the warning that people saw", async () => {
    const first = message("w1", [part("a", "North", 4, 20)], {
      expired_at: at(8),
    });
    const second = update("w2", "w1", 8, [part("b", "North", 16, 20)], {
      expired_at: at(12),
    });
    const third = update("w3", ["w2", "w1"], 12, [part("c", "North", 18, 23)]);
    const found = await findStandingIn([third], NOW, reader(first, second));
    expect([...found]).toEqual(["c"]);
  });

  it("bring back no place that an earlier Update had let go", async () => {
    const first = message("w1", [part("a", "North, South", 4, 20)], {
      expired_at: at(8),
    });
    const second = update("w2", "w1", 8, [part("b", "North", 8, 20)], {
      expired_at: at(12),
    });
    const third = update("w3", ["w2", "w1"], 12, [
      part("north", "North", 12, 20),
      part("south", "South", 18, 23),
    ]);
    const found = await findStandingIn([third], NOW, reader(first, second));
    expect(found.size).toBe(0);
  });

  it("end the search when two Updates name each other", async () => {
    const one = update("w1", "w2", 12, [part("a", "North", 16, 20)], {
      expired_at: at(12),
    });
    const two = update("w2", "w1", 12, [part("b", "North", 18, 23)], {
      expired_at: at(12),
    });
    expect((await findStandingIn([two], NOW, reader(one, two))).size).toBe(0);
  });

  it("stay on the page when the replaced warning cannot be read", async () => {
    const down = vi
      .fn()
      .mockResolvedValue({ reason: "offline", status: "unavailable" });
    const second = update("w2", "w1", 12, [part("late", "North", 18, 23)]);
    expect([...(await findStandingIn([second], NOW, down))]).toEqual(["late"]);
  });

  it("need no read for a new warning or an Update that has started", async () => {
    const read = reader();
    const alerts = [
      message("w1", [part("a", "North", 18, 23)]),
      update("w2", "w0", 12, [part("b", "North", 12, 23)]),
    ];
    expect((await findStandingIn(alerts, NOW, read)).size).toBe(0);
    expect(read).not.toHaveBeenCalled();
  });
});
