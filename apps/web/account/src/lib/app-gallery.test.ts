import { APP_AUTH_KEYS } from "@barrelsgd/ui/lib/app-status";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { galleryTile, helpHref, storeHref } from "./app-gallery";

const settings = vi.hoisted(() => ({ env: { ACCOUNT_APP_URL: "" } }));
vi.mock("@/env", () => settings);

const LIVE_ADDRESS = /^https:\/\/(?:[a-z0-9-]+\.)?barrels\.gd/u;

beforeEach(() => {
  settings.env.ACCOUNT_APP_URL = "https://account.barrels.gd";
});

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

describe("the address of an app this host has no setting for", () => {
  it("is the live one on the live site", () => {
    expect(galleryTile(app, {}).href).toBe("https://scan.barrels.gd");
    expect(storeHref()).toBe("https://barrels.gd");
    expect(helpHref()).toBe("https://barrels.gd/contact/");
  });

  it("is never a live one on staging", () => {
    settings.env.ACCOUNT_APP_URL = "https://account.staging.barrels.gd";
    expect(galleryTile(app, {}).href).toBe("https://scan.staging.barrels.gd");
    expect(storeHref()).toBe("https://barrels.staging.barrels.gd");
    expect(helpHref()).toBe("https://barrels.staging.barrels.gd/contact/");
    for (const key of Object.values(APP_AUTH_KEYS).flat())
      expect(galleryTile({ ...app, key }, {}).href ?? "").not.toMatch(
        LIVE_ADDRESS
      );
  });
});
