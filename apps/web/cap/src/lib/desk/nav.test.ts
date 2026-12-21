import { describe, expect, it } from "vitest";
import { DESK_NAV_ITEMS, deskNavGroups, deskNavItems } from "./nav";
import type { DeskPermissions } from "./permissions";

const NONE: DeskPermissions = {
  approve: false,
  areasManage: false,
  cancel: false,
  create: false,
  deliveryRetry: false,
  disseminationRecord: false,
  edit: false,
  emergencyPublish: false,
  escalate: false,
  expire: false,
  feedDelete: false,
  feedsManage: false,
  importAlert: false,
  integrationsRead: false,
  libraryApprove: false,
  libraryManage: false,
  postEventRecord: false,
  publish: false,
  read: false,
  review: false,
  settingsManage: false,
  submit: false,
  webhooksManage: false,
};

const ALL: DeskPermissions = {
  approve: true,
  areasManage: true,
  cancel: true,
  create: true,
  deliveryRetry: true,
  disseminationRecord: true,
  edit: true,
  emergencyPublish: true,
  escalate: true,
  expire: true,
  feedDelete: true,
  feedsManage: true,
  importAlert: true,
  integrationsRead: true,
  libraryApprove: true,
  libraryManage: true,
  postEventRecord: true,
  publish: true,
  read: true,
  review: true,
  settingsManage: true,
  submit: true,
  webhooksManage: true,
};

function labels(permissions: DeskPermissions): string[] {
  return deskNavItems(permissions).map((item) => item.label);
}

describe("desk menu", () => {
  it("lists all 13 items in display order for an account with every permission", () => {
    expect(labels(ALL)).toEqual([
      "Board",
      "New warning",
      "GMS alerts",
      "Areas",
      "Audit",
      "Statistics",
      "Feeds",
      "Integrations",
      "Settings",
      "Impact matrix",
      "Hazard profiles",
      "Import",
      "Public alerts",
    ]);
    expect(DESK_NAV_ITEMS).toHaveLength(13);
  });

  it("shows only the always-on items to a signed-in account with no CAP permission", () => {
    expect(labels(NONE)).toEqual([
      "Board",
      "Impact matrix",
      "Hazard profiles",
      "Public alerts",
    ]);
  });

  it("gates the create items on their own keys", () => {
    expect(
      labels({ ...NONE, create: true, escalate: true, importAlert: true })
    ).toEqual([
      "Board",
      "New warning",
      "GMS alerts",
      "Impact matrix",
      "Hazard profiles",
      "Import",
      "Public alerts",
    ]);
  });

  it("gates the read items on cap.alert.read", () => {
    expect(labels({ ...NONE, read: true })).toEqual([
      "Board",
      "Areas",
      "Audit",
      "Statistics",
      "Impact matrix",
      "Hazard profiles",
      "Public alerts",
    ]);
  });

  it("gates feeds, integrations and settings on their own permissions", () => {
    expect(
      labels({
        ...NONE,
        feedsManage: true,
        integrationsRead: true,
        settingsManage: true,
      })
    ).toEqual([
      "Board",
      "Feeds",
      "Integrations",
      "Settings",
      "Impact matrix",
      "Hazard profiles",
      "Public alerts",
    ]);
  });

  it("has a unique href for every item, so the links can be keyed", () => {
    const hrefs = DESK_NAV_ITEMS.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("keeps the board first and the public site last", () => {
    expect(DESK_NAV_ITEMS[0]?.href).toBe("/desk");
    expect(DESK_NAV_ITEMS.at(-1)?.href).toBe("/");
  });

  it("groups every visible item once, and drops empty groups", () => {
    const groups = deskNavGroups(ALL);
    const hrefs = groups.flatMap((group) => group.items.map((i) => i.id));
    expect([...hrefs].sort()).toEqual(
      DESK_NAV_ITEMS.map((item) => item.href).sort()
    );
    const limited = deskNavGroups(NONE);
    expect(limited.map((group) => group.id)).toEqual([
      "warnings",
      "library",
      "public",
    ]);
  });

  it("matches the board and the public hub on their own path only", () => {
    const items = deskNavGroups(ALL).flatMap((group) => group.items);
    const exact = items
      .filter((item) => "activeMatch" in item && item.activeMatch === "exact")
      .map((item) => item.id);
    expect(exact.sort()).toEqual(["/", "/desk"]);
  });
});
