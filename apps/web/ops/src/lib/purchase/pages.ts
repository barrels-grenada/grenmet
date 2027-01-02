export const PURCHASE_SUBJECT = {
  "purchase-save": "Purchase order saved.",
  "purchase-policy-save": "Approval levels saved.",
};
export const PURCHASE_PAGE =
  /^\/[A-Za-z0-9-]+\/purchase-orders(?:\/(?:new|settings|[\da-f-]{36}(?:\/edit)?))?$/iu;
export const UNKNOWN_DRAFT =
  "We could not confirm whether the draft was saved. Check the purchase order list in a new tab before sending again. The same send cannot make a second draft.";
export const UNKNOWN_ORDER =
  "We could not confirm whether the order changed. Read the order again in a new tab, then repeat this send from here if needed. The same send cannot act twice.";
export const UNKNOWN_POLICY =
  "We could not confirm whether the levels were saved. Read the current levels again and compare them with your changes before saving.";

const POST =
  /^purchase-orders\/(new|settings|[\da-f-]{36})\/(save|submit|withdraw|approve|return|reject)$/u;

export function purchaseFormPage(org: string, route: string) {
  const match = POST.exec(route);
  if (!match) return null;
  const [, id, action] = match;
  if ((id === "new" || id === "settings") && action !== "save") return null;
  const suffix =
    action === "save" && id !== "settings" && id !== "new" ? "/edit" : "";
  return `/${encodeURIComponent(org)}/purchase-orders/${id}${suffix}`;
}
