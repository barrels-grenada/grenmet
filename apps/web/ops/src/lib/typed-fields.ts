import { ANSWER_FIELD, REMARK_FIELD } from "@/lib/fleet/inputs";

/** What a person fills in on the vehicle, key and pass forms, by field name. */
const LABELS: Record<string, string> = {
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
  text: "Conditions",
  valid_from: "First day",
  visitor: "Name of the visitor",
};

const point = (key: string) => key.replaceAll("_", " ");

/** The label of a typed field for the page that gives a refused text back. */
export function typedField(name: string): string | undefined {
  if (name.startsWith(ANSWER_FIELD)) {
    return `Answer: ${point(name.slice(ANSWER_FIELD.length))}`;
  }
  if (name.startsWith(REMARK_FIELD)) {
    return `Remark: ${point(name.slice(REMARK_FIELD.length))}`;
  }
  return Object.hasOwn(LABELS, name) ? LABELS[name] : undefined;
}
