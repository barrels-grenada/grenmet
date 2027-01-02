import { ANSWER_FIELD, REMARK_FIELD } from "@/lib/fleet/inputs";

/** What a person fills in on the vehicle, key, pass, tenant, budget and Security forms, by field name. */
const LABELS: Record<string, string> = {
  action_taken: "What you did",
  alone_reason: "Why nobody else could do it",
  happened_at: "Date and time",
  outcome: "How it ended",
  per_shift: "Rounds in each shift",
  points: "Points",
  asset_code: "Asset code",
  home_place: "Where it belongs",
  insurance_until: "Insurance until",
  licence_until: "Licence until",
  max_months: "Longest time in months",
  registration: "Registration",
  service_due_on: "Service due",
  activity: "What the company does",
  budget_line: "Budget line",
  budget_year: "Year of the budget",
  budgeted: "Amount in the budget",
  details: "Details",
  item: "What you ask for",
  replaces_item: "The item in the budget",
  requested: "Amount you ask for",
  substitute_reason: "Why this one instead",
  code: "Code",
  company_name: "Company",
  description: "What it is",
  end_date: "End date",
  expiry_date: "Last day of the document",
  issued_to: "Handed to",
  lines: "Items",
  notice_days: "Notice in days",
  officer: "Officer",
  place: "Where it is",
  quantity: "How many",
  representative: "For the company",
  site: "Site",
  size_m2: "Size in square metres",
  start_date: "Start date",
  applicant_name: "Name",
  company: "Company",
  due_back_at: "Due back",
  escort: "Escort",
  holder_company: "Company",
  holder_name: "Name",
  host: "Comes to see",
  label: "Name of the level",
  last_day: "Last day",
  name: "Name",
  note: "Note",
  number: "Number",
  odometer_km: "Odometer in km",
  opens: "What it opens",
  phone: "Phone",
  reason: "Reason",
  text: "Text",
  valid_from: "First day",
  visitor: "Name of the visitor",
};

const point = (key: string) => key.replaceAll("_", " ");

/** Forms with rows number their fields: `name.0`. */
const ROW = /^([a-z]{1,20})\.(\d{1,3})$/u;
const ROW_LABELS: Record<string, string> = {
  condition: "Condition",
  email: "Email",
  name: "Name",
  note: "Note",
  phone: "Phone",
  role: "Role",
};

/** Which row it is: the item of a hand-over check by name, others by number. */
function rowName(row: string, form: Record<string, unknown>): string {
  const item = form[`item.${row}`];
  return typeof item === "string"
    ? `of ${form[`area.${row}`]}, ${item}`
    : String(Number(row) + 1);
}

/** The label of a typed field for the page that gives a refused text back. */
export function typedField(
  name: string,
  form: Record<string, unknown> = {}
): string | undefined {
  if (name.startsWith(ANSWER_FIELD)) {
    return `Answer: ${point(name.slice(ANSWER_FIELD.length))}`;
  }
  if (name.startsWith(REMARK_FIELD)) {
    return `Remark: ${point(name.slice(REMARK_FIELD.length))}`;
  }
  const [, field = "", row = ""] = ROW.exec(name) ?? [];
  if (Object.hasOwn(ROW_LABELS, field)) {
    return `${ROW_LABELS[field]} ${rowName(row, form)}`;
  }
  return Object.hasOwn(LABELS, name) ? LABELS[name] : undefined;
}
