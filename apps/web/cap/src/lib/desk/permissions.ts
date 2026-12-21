/**
 * Which desk actions to offer. Display only: FastAPI checks every permission
 * again on each call, so a stale page can never grant anything.
 */
export interface DeskPermissions {
  /** `cap.alert.approve`: approve a submitted alert. */
  approve: boolean;
  /** `cap.areas.manage`: save predefined areas. */
  areasManage: boolean;
  /** `cap.alert.cancel`: withdraw a published alert with a public Cancel message. */
  cancel: boolean;
  create: boolean;
  /** `cap.delivery.retry`: retry a failed delivery channel of a published alert. */
  deliveryRetry: boolean;
  /** `cap.dissemination.record`: record a call, radio message or other contact that told someone about a published warning. */
  disseminationRecord: boolean;
  edit: boolean;
  emergencyPublish: boolean;
  /** `cap.alert.escalate`: raise a saved GMS alert to a warning draft. */
  escalate: boolean;
  /** `cap.alert.expire`: mark a published alert expired without a new message. */
  expire: boolean;
  /** `cap.feed.delete`: delete an external feed source. */
  feedDelete: boolean;
  /** `cap.feed.manage`: list, add and change external feed sources. */
  feedsManage: boolean;
  /** `cap.alert.import`: import a CAP alert from XML or a URL. */
  importAlert: boolean;
  /** `cap.integrations.read`: read the integrations status page. */
  integrationsRead: boolean;
  /** `cap.library.approve`: approve a hazard profile version. */
  libraryApprove: boolean;
  libraryManage: boolean;
  /** `cap.postevent.record`: add a review note to a closed warning (expired or cancelled). */
  postEventRecord: boolean;
  publish: boolean;
  read: boolean;
  /** `cap.alert.review`: record a review of an alert. */
  review: boolean;
  /** `cap.settings.manage`: read and change CAP sender settings. */
  settingsManage: boolean;
  submit: boolean;
  /** `cap.webhooks.manage`: register, change and disable webhooks. */
  webhooksManage: boolean;
}

interface Access {
  is_superuser: boolean;
  permission_keys: readonly string[];
}

export function deskPermissions(access: Access): DeskPermissions {
  const has = (key: string) =>
    access.is_superuser || access.permission_keys.includes(key);
  return {
    approve: has("cap.alert.approve"),
    areasManage: has("cap.areas.manage"),
    cancel: has("cap.alert.cancel"),
    create: has("cap.alert.create"),
    deliveryRetry: has("cap.delivery.retry"),
    disseminationRecord: has("cap.dissemination.record"),
    edit: has("cap.alert.edit"),
    emergencyPublish: has("cap.alert.publish_emergency"),
    escalate: has("cap.alert.escalate"),
    expire: has("cap.alert.expire"),
    feedDelete: has("cap.feed.delete"),
    feedsManage: has("cap.feed.manage"),
    importAlert: has("cap.alert.import"),
    integrationsRead: has("cap.integrations.read"),
    libraryApprove: has("cap.library.approve"),
    libraryManage: has("cap.library.manage"),
    postEventRecord: has("cap.postevent.record"),
    publish: has("cap.alert.publish"),
    read: has("cap.alert.read"),
    review: has("cap.alert.review"),
    settingsManage: has("cap.settings.manage"),
    submit: has("cap.alert.submit"),
    webhooksManage: has("cap.webhooks.manage"),
  };
}
