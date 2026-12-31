import type { DeskGate } from "@/lib/desk/gate";
import type { DeskPermissions } from "@/lib/desk/permissions";

export const ALL_PERMISSIONS: DeskPermissions = {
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

export const NO_ADMIN_PERMISSIONS: DeskPermissions = {
  ...ALL_PERMISSIONS,
  areasManage: false,
  feedDelete: false,
  feedsManage: false,
  integrationsRead: false,
  settingsManage: false,
  webhooksManage: false,
};

/** The account of `staffGate()`, and of the page in the tests. */
export const STAFF_ID = "11111111-1111-4111-8111-111111111111";

/** The same person without access to the desk. */
export const REFUSED_GATE: Extract<DeskGate, { status: "refused" }> = {
  email: "forecaster@example.test",
  name: "Forecaster",
  status: "refused",
  userId: STAFF_ID,
};

/** A signed-in staff gate. Pass overrides to remove a permission. */
export function staffGate(
  permissions: Partial<DeskPermissions> = {}
): Extract<DeskGate, { status: "staff" }> {
  return {
    accessToken: "token-test",
    email: "forecaster@example.test",
    name: "Forecaster",
    permissions: { ...ALL_PERMISSIONS, ...permissions },
    status: "staff",
    userId: STAFF_ID,
  };
}
