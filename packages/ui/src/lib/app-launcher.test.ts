import { describe, expect, it } from "vitest";
import { appById } from "./app-catalogue";
import type { LauncherAppKey, LauncherUrls } from "./app-launcher";
import {
  buildLauncherGroups,
  FALLBACK_APP_KEYS,
  isLauncherAppKey,
  isListedInLauncher,
  LAUNCHER_APPS,
  launcherAppMeta,
} from "./app-launcher";
import { appStatus, isAppId } from "./app-status";

const KEYS = Object.keys(LAUNCHER_APPS).filter(isLauncherAppKey);

// An address for every app, so only the rules decide what shows.
const URLS: LauncherUrls = Object.fromEntries(
  KEYS.map((key) => [key, `https://${key}.test`])
);

function tileKeys(groups: ReturnType<typeof buildLauncherGroups>) {
  return groups.flatMap((group) => group.tiles.map((tile) => tile.key));
}

describe("launcher and catalogue", () => {
  it("keeps every launcher-only key a staff tool", () => {
    // A key the catalogue does not know can never be advertised.
    for (const key of KEYS) {
      if (!isAppId(key)) {
        expect(LAUNCHER_APPS[key].staff, key).toBe(true);
      }
    }
  });

  it("gives the colour, icon and label of a catalogue app by id", () => {
    expect(launcherAppMeta("bookings")).toBe(LAUNCHER_APPS.bookings);
    expect(launcherAppMeta("jobs")).toBeUndefined();
  });

  it("advertises only public apps the catalogue lists as live", () => {
    const groups = buildLauncherGroups([], URLS);
    const expected = KEYS.filter(
      (key) => !LAUNCHER_APPS[key].staff && appStatus(key) === "live"
    );
    expect(tileKeys(groups).sort()).toEqual([...expected].sort());
    for (const key of tileKeys(groups)) {
      expect(appById(key)?.status, key).toBe("live");
    }
  });

  it("gives a hidden public app no tile, joined or not", () => {
    expect(appStatus("mbia")).toBe("hidden");
    expect(isListedInLauncher("mbia")).toBe(false);
    expect(tileKeys(buildLauncherGroups([], URLS))).not.toContain("mbia");
    expect(
      tileKeys(buildLauncherGroups([{ joined: true, key: "mbia" }], URLS))
    ).not.toContain("mbia");
  });

  it("shows no staff tool to someone who has not joined it", () => {
    const shown = tileKeys(
      buildLauncherGroups(
        KEYS.map((key) => ({ joined: false, key })),
        URLS
      )
    );
    for (const key of shown) {
      expect(LAUNCHER_APPS[key].staff, key).toBe(false);
    }
  });

  it("shows a joined staff tool whatever its store status", () => {
    const staff: LauncherAppKey[] = KEYS.filter(
      (key) => LAUNCHER_APPS[key].staff
    );
    expect(appStatus("barrels-admin")).toBe("hidden");
    expect(appStatus("hr")).toBe("soon");
    const groups = buildLauncherGroups(
      staff.map((key) => ({ joined: true, key })),
      URLS
    );
    const yours = groups.find((group) => group.id === "your-apps");
    expect(yours?.tiles.map((tile) => tile.key)).toEqual(["account", ...staff]);
  });

  it("keeps the fallback list to live apps", () => {
    for (const key of FALLBACK_APP_KEYS) {
      expect(appStatus(key), key).toBe("live");
    }
    expect(tileKeys(buildLauncherGroups(null, URLS))).toEqual([
      ...FALLBACK_APP_KEYS,
    ]);
  });
});
