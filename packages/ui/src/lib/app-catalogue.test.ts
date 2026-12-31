import { describe, expect, it } from "vitest";
import * as catalogueModule from "./app-catalogue";
import {
  APP_CATEGORIES,
  appById,
  appsInCategory,
  comingSoonApps,
  liveApps,
  publicApps,
} from "./app-catalogue";
import { LAUNCHER_APPS } from "./app-launcher";
import type { AppId, PublicAppId } from "./app-status";
import { APP_STATUS, appStatus } from "./app-status";

// Counted from the owner's choices of 3 Dec 2026 (#2475), plus Janitor, a
// Barrels product since ADR-0079 (7 Dec 2026, #2891), and Games and
// the Airports Authority website (home page choice, 27 Dec 2026). Learn is live
// since 30 Dec 2026. Apps the owner chose not
// to list are simply absent; `hidden` counts only the existing launcher keys the
// status map names so they get no public tile.
const PICKED = { hidden: 2, live: 17, soon: 22 } as const;
// Scan is live but a companion tool: it has a status and a record, not a listing.
const COMPANIONS = 1;
const TOTAL = PICKED.hidden + PICKED.live + PICKED.soon;

const HTTPS_HOST = /^https:\/\/[a-z.]+$/u;

// Compile-time proof: no id whose status is "hidden" is a `PublicAppId`, the
// only key the catalogue's details accept. `tsc` fails here if one becomes so.
type Assert<T extends true> = T;
type HiddenAppId = {
  [Id in AppId]: (typeof APP_STATUS)[Id] extends "hidden" ? Id : never;
}[AppId];
type NoHiddenPublicId = Assert<
  Extract<HiddenAppId, PublicAppId> extends never ? true : false
>;

const APP_CATALOGUE_IDS = Object.keys(APP_STATUS);

const HIDDEN_IDS = APP_CATALOGUE_IDS.filter((id) => appStatus(id) === "hidden");

describe("app catalogue", () => {
  it("holds every listed app once", () => {
    expect(APP_CATALOGUE_IDS).toHaveLength(TOTAL);
    expect(new Set(APP_CATALOGUE_IDS).size).toBe(TOTAL);
  });

  it("gives every id a status", () => {
    for (const id of APP_CATALOGUE_IDS) {
      expect(["live", "soon", "hidden"], id).toContain(appStatus(id));
    }
    expect(appStatus("not-an-app")).toBeUndefined();
  });

  it("matches the owner's counts", () => {
    expect(liveApps()).toHaveLength(PICKED.live - COMPANIONS);
    expect(comingSoonApps()).toHaveLength(PICKED.soon);
    expect(HIDDEN_IDS).toHaveLength(PICKED.hidden);
    expect(publicApps()).toHaveLength(PICKED.live + PICKED.soon - COMPANIONS);
  });

  it("never returns a hidden app from a public selector", () => {
    const listed = new Set<string>([
      ...publicApps().map((app) => app.id),
      ...liveApps().map((app) => app.id),
      ...comingSoonApps().map((app) => app.id),
      ...APP_CATEGORIES.flatMap((c) => appsInCategory(c.id)).map((a) => a.id),
    ]);
    for (const id of HIDDEN_IDS) {
      expect(listed.has(id), id).toBe(false);
      expect(appById(id), id).toBeUndefined();
    }
  });

  it("keeps the staff consoles out of the public list", () => {
    expect(appStatus("barrels-admin")).toBe("hidden");
    expect(appById("barrels-admin")).toBeUndefined();
    expect(appById("gaa-admin")).toBeUndefined();
  });

  it("treats an id that is not in the status map as not listed", () => {
    expect(appStatus("not-an-app")).toBeUndefined();
    expect(appById("not-an-app")).toBeUndefined();
    expect(publicApps().map((app) => app.id)).not.toContain("not-an-app");
  });

  it("names hidden ids only as existing launcher keys", () => {
    expect([...HIDDEN_IDS].sort()).toEqual(
      Object.keys(LAUNCHER_APPS)
        .filter((key) => appStatus(key) === "hidden")
        .sort()
    );
  });

  it("exports no string that contains a hidden id, apart from the status map", () => {
    // Every exported value of the catalogue, and every selector's result.
    const reachable: unknown[] = [
      ...Object.values(catalogueModule),
      publicApps(),
      liveApps(),
      comingSoonApps(),
      ...APP_CATEGORIES.map((category) => appsInCategory(category.id)),
      ...APP_CATALOGUE_IDS.map((id) => appById(id)),
    ];
    const strings: string[] = [];
    const walk = (node: unknown) => {
      if (typeof node === "string") {
        strings.push(node);
      } else if (Array.isArray(node)) {
        node.forEach(walk);
      } else if (node !== null && typeof node === "object") {
        strings.push(...Object.keys(node));
        Object.values(node).forEach(walk);
      }
    };
    walk(reachable);
    expect(strings).toContain("bookings");
    for (const id of HIDDEN_IDS) {
      expect(
        strings.filter((text) => text.includes(id)),
        id
      ).toEqual([]);
    }
  });

  it("cannot type a hidden id as one that carries details", () => {
    // `NoHiddenPublicId` (top of this file) stops compiling if it can.
    const proof: NoHiddenPublicId = true;
    const listed: PublicAppId = "bookings";
    expect(proof).toBe(true);
    expect(appById(listed)).toBeDefined();
    for (const id of HIDDEN_IDS) {
      expect(appById(id), id).toBeUndefined();
    }
  });

  it("splits the public apps into live and coming soon", () => {
    expect(liveApps().every((app) => app.status === "live")).toBe(true);
    expect(comingSoonApps().every((app) => app.status === "soon")).toBe(true);
  });

  it("finds a public app by id", () => {
    expect(appById("bookings")?.name).toBe("Bookings");
    expect(appById("hr")?.status).toBe("soon");
    expect(appById("education")?.url).toBe("https://learn.barrels.gd");
    expect(appById("not-an-app")).toBeUndefined();
  });

  it("puts every public app in exactly one known category", () => {
    const byCategory = APP_CATEGORIES.flatMap((c) => appsInCategory(c.id));
    expect(byCategory).toHaveLength(publicApps().length);
    expect(new Set(byCategory.map((app) => app.id)).size).toBe(
      publicApps().length
    );
    expect(appsInCategory("events").map((app) => app.id)).toEqual([
      "events",
      "games",
    ]);
  });

  it("gives an address only to live apps, over https", () => {
    for (const app of publicApps()) {
      if (app.status === "soon") {
        expect(app.url, app.id).toBeUndefined();
      } else if (app.url) {
        expect(app.url, app.id).toMatch(HTTPS_HOST);
      }
    }
  });

  it("keeps the Scan companion tool out of every listing", () => {
    expect(appById("printix")?.companion).toBe(true);
    for (const list of [publicApps(), liveApps(), comingSoonApps()]) {
      expect(list.map((app) => app.id)).not.toContain("printix");
    }
  });

  it("marks the scanner as a phone app", () => {
    expect(appById("printix")?.kind).toBe("pwa");
    expect(appById("printix")?.name).toBe("Scanner");
    expect(appById("printix")?.url).toBe("https://scan.barrels.gd");
  });

  it("never carries an empty name or summary", () => {
    for (const app of publicApps()) {
      expect(app.name.trim(), app.id).not.toBe("");
      if (app.summary !== undefined) {
        expect(app.summary.trim(), app.id).not.toBe("");
      }
    }
  });
});
