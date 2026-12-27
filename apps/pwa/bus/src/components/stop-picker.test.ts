import { describe, expect, it } from "vitest";
import { stopsByRoute } from "@/components/stop-picker";
import { timetable } from "@/test/bus-data";

const names = (plan: ReturnType<typeof timetable>, search = "") =>
  stopsByRoute(plan, search).flatMap(({ stops }) =>
    stops.map((stop) => stop.name)
  );

describe("the stops to choose from", () => {
  it("are those where a bus to the airport calls", () => {
    const plan = timetable();
    expect(names(plan)).toContain("Coral Bay");
    const trips = plan.detail.trips.map((trip) =>
      trip.direction === "inbound"
        ? {
            ...trip,
            stops: trip.stops.filter((stop) => stop.stopName !== "Coral Bay"),
          }
        : trip
    );
    const [home] = trips.filter((trip) => trip.direction === "outbound");
    if (!home) {
      throw new Error("The test timetable has no bus home");
    }
    const onlyHome = {
      ...home,
      id: 300,
      stops: [
        {
          sequence: 1,
          stopId: 5,
          stopName: "Coral Bay",
          time: "15:10",
          timepoint: true,
        },
      ],
    };
    const changed = {
      ...plan,
      detail: { ...plan.detail, trips: [...trips, onlyHome] },
    };
    // The catalogue still lists Coral Bay under the route, for the bus home.
    expect(names(changed)).not.toContain("Coral Bay");
    expect(names(changed)).toContain("Palm Row");
  });
});
