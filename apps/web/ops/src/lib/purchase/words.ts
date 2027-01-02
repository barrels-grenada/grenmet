import type {
  PurchaseContent,
  PurchaseDetail,
  PurchaseSummary,
} from "@barrelsgd/api-client";
import { money } from "./inputs";

export const statuses = {
  draft: "Draft",
  waiting: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
} as const;
export const orderNumber = ({
  number,
  issue_year,
}: Pick<PurchaseSummary, "number" | "issue_year">) =>
  number === null ? "Unnumbered order" : `${issue_year}-${number}`;

export function nameOf(detail: Pick<PurchaseDetail, "people">, id: string) {
  return (
    detail.people.find((person) => person.id === id)?.name || "Name unknown"
  );
}

export function termsOf(
  order: Pick<
    PurchaseContent,
    "supplier" | "currency" | "total_minor" | "budget_reference" | "budget_year"
  >
) {
  return [
    { label: "Supplier", text: order.supplier },
    { label: "Total", text: `${order.currency} ${money(order.total_minor)}` },
    { label: "Budget reference", text: order.budget_reference },
    { label: "Budget year", text: String(order.budget_year) },
  ];
}

export const decisionLabels = {
  approve: "Approved",
  reject: "Rejected",
  return: "Returned for changes",
  submit: "Submitted",
  withdraw: "Withdrawn",
} as const;
