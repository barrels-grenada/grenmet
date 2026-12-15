import { describe, expect, it } from "vitest";
import { galleryTile } from "./app-gallery";

const app = {
  can_join: false,
  can_leave: false,
  joined: true,
  key: "ticketing",
  label: "Ticketing",
  pending: false,
};

describe("galleryTile", () => {
  it("shows the companion tool Scan by its short name", () => {
    expect(galleryTile(app, {}).name).toBe("Scan");
  });

  it("uses the catalogue name for a listed app", () => {
    expect(galleryTile({ ...app, key: "bookings" }, {}).name).toBe("Bookings");
  });
});
