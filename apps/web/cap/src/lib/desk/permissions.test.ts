import { describe, expect, it } from "vitest";
import { deskPermissions } from "./permissions";

describe("deskPermissions", () => {
  it("maps each admin screen to the key the API enforces", () => {
    const perms = deskPermissions({
      is_superuser: false,
      permission_keys: [
        "cap.alert.read",
        "cap.settings.manage",
        "cap.feed.manage",
      ],
    });
    expect(perms.read).toBe(true);
    expect(perms.settingsManage).toBe(true);
    expect(perms.feedsManage).toBe(true);
    expect(perms.integrationsRead).toBe(false);
    expect(perms.publish).toBe(false);
  });

  it("gives cancel and expire their own keys, not publish's", () => {
    const publishOnly = deskPermissions({
      is_superuser: false,
      permission_keys: ["cap.alert.publish"],
    });
    expect(publishOnly.cancel).toBe(false);
    expect(publishOnly.expire).toBe(false);
    const cancelOnly = deskPermissions({
      is_superuser: false,
      permission_keys: ["cap.alert.cancel"],
    });
    expect(cancelOnly.cancel).toBe(true);
    expect(cancelOnly.expire).toBe(false);
    const expireOnly = deskPermissions({
      is_superuser: false,
      permission_keys: ["cap.alert.expire"],
    });
    expect(expireOnly.expire).toBe(true);
    expect(expireOnly.cancel).toBe(false);
  });

  it("gives each split action its own key, not the broad key it left", () => {
    const broad = deskPermissions({
      is_superuser: false,
      permission_keys: [
        "cap.alert.approve",
        "cap.alert.create",
        "cap.settings.manage",
        "cap.integrations.manage",
        "cap.feed.manage",
      ],
    });
    expect(broad.approve).toBe(true);
    expect(broad.create).toBe(true);
    expect(broad.review).toBe(false);
    expect(broad.importAlert).toBe(false);
    expect(broad.escalate).toBe(false);
    expect(broad.areasManage).toBe(false);
    expect(broad.integrationsRead).toBe(false);
    expect(broad.webhooksManage).toBe(false);
    expect(broad.feedDelete).toBe(false);
    const split = deskPermissions({
      is_superuser: false,
      permission_keys: [
        "cap.alert.review",
        "cap.alert.import",
        "cap.alert.escalate",
        "cap.areas.manage",
        "cap.integrations.read",
        "cap.webhooks.manage",
        "cap.feed.delete",
      ],
    });
    expect(split.review).toBe(true);
    expect(split.importAlert).toBe(true);
    expect(split.escalate).toBe(true);
    expect(split.areasManage).toBe(true);
    expect(split.integrationsRead).toBe(true);
    expect(split.webhooksManage).toBe(true);
    expect(split.feedDelete).toBe(true);
    expect(split.approve).toBe(false);
    expect(split.create).toBe(false);
  });

  it("gives the dissemination record its own key; publish alone does not let a forecaster record who was told", () => {
    const publishOnly = deskPermissions({
      is_superuser: false,
      permission_keys: ["cap.alert.publish"],
    });
    expect(publishOnly.disseminationRecord).toBe(false);
    const recorder = deskPermissions({
      is_superuser: false,
      permission_keys: ["cap.dissemination.record"],
    });
    expect(recorder.disseminationRecord).toBe(true);
    expect(recorder.publish).toBe(false);
  });

  it("gives the post-event review its own key; publish or the dissemination record alone do not let a forecaster add a review note", () => {
    const publishOnly = deskPermissions({
      is_superuser: false,
      permission_keys: ["cap.alert.publish"],
    });
    expect(publishOnly.postEventRecord).toBe(false);
    const recordOnly = deskPermissions({
      is_superuser: false,
      permission_keys: ["cap.dissemination.record"],
    });
    expect(recordOnly.postEventRecord).toBe(false);
    const reviewer = deskPermissions({
      is_superuser: false,
      permission_keys: ["cap.postevent.record"],
    });
    expect(reviewer.postEventRecord).toBe(true);
    expect(reviewer.disseminationRecord).toBe(false);
  });

  it("gives a superuser every permission", () => {
    const perms = deskPermissions({ is_superuser: true, permission_keys: [] });
    expect(perms.integrationsRead).toBe(true);
    expect(perms.webhooksManage).toBe(true);
    expect(perms.settingsManage).toBe(true);
  });
});
