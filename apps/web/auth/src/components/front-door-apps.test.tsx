// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  AppIdentity,
  BarrelsAppsRow,
  FRONT_DOOR_APPS,
  frontDoorKey,
} from "@/components/front-door-apps";

describe("frontDoorKey", () => {
  it("knows the Barrels apps and the scanner's retired name", () => {
    expect(frontDoorKey("shopkeeper")).toBe("shopkeeper");
    expect(frontDoorKey(" Janitor ")).toBe("janitor");
    expect(frontDoorKey("printix")).toBe("ticketing");
  });

  it("has no icon for other organisations' apps, an unknown name or nothing", () => {
    for (const value of [
      "gms",
      "gaa-admin",
      "mbia",
      "weather",
      "x",
      "",
      null,
    ]) {
      expect(frontDoorKey(value)).toBeNull();
    }
    // Not even a name that is a property of every object.
    expect(frontDoorKey("constructor")).toBeNull();
  });
});

describe("AppIdentity", () => {
  it("names the app and the Barrels account, with a decorative icon", () => {
    const { container } = render(<AppIdentity appKey="shopkeeper" />);
    expect(screen.getByTestId("app-identity")).toHaveTextContent(
      "You are signing in to Shop Keeper with your Barrels account."
    );
    expect(container.querySelector("[aria-hidden='true'] svg")).not.toBeNull();
  });
});

describe("BarrelsAppsRow", () => {
  it("lists the other Barrels apps, never the current one or the scanner", () => {
    render(<BarrelsAppsRow current="shopkeeper" />);
    const row = screen.getByRole("region", { name: "Barrels apps" });
    const names = within(row)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(names).toEqual(["Bookings", "Events", "Salesbus", "Janitor"]);
    expect(names).not.toContain("Events Scanner");
  });

  it("lists no link: a signed-out page leads nowhere but the sign-in", () => {
    render(<BarrelsAppsRow current="events" />);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("covers every entry flagged as listed", () => {
    const listed = Object.values(FRONT_DOOR_APPS).filter((app) => app.listed);
    expect(listed.length).toBeGreaterThanOrEqual(4);
  });
});
