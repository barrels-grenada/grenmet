import type {
  FoundItemState,
  PropertyCategory,
  RequestAction,
  RequestHistoryEntry,
  RequestKind,
  RequestMailState,
  RequestState,
  SenderRequestDetail,
} from "@barrelsgd/api-client";
import { longDay } from "@/lib/report-format";

/** Plain words for what FastAPI names in codes (#1892). A missing one fails the type check. */

export const KINDS: Record<RequestKind, string> = {
  lost_property: "Lost property",
  assistance: "Passenger assistance",
  feedback: "Feedback or compliment",
  noise: "Noise complaint",
  footage: "Camera footage request",
  filming: "Filming and photography",
  late_opening: "Late opening",
  cold_storage: "Cold storage",
};

export const STATES: Record<RequestState, string> = {
  new: "New",
  in_progress: "In progress",
  waiting_for_sender: "Waiting for the sender",
  done: "Done",
  declined: "Declined",
};

export const ACTIONS: Record<RequestAction, string> = {
  received: "Received",
  started: "Work started",
  waiting: "Question to the sender",
  completed: "Completed",
  declined: "Declined",
  approved: "Approved",
  refused: "Refused",
  reopened: "Opened again",
  assigned: "Assignment changed",
  note: "Internal note",
  contact_removed: "Contact details and answers removed",
};

const MAIL: Record<RequestMailState, string> = {
  waiting: "The mail to the sender has not left yet.",
  sent: "Mailed to the sender.",
  not_sent: "The mail to the sender was not sent.",
};

/** What became of the mail of one step, or null when there is nothing to say. */
export function mailWords(line: RequestHistoryEntry): string | null {
  if (line.mail) return MAIL[line.mail];
  return line.sent_to_sender
    ? "Written to the sender. It is no longer known whether the mail arrived."
    : null;
}

type Details = NonNullable<SenderRequestDetail["details"]>;
type FieldOf<T> = T extends unknown ? Exclude<keyof T, "kind"> : never;
type Field = FieldOf<Details>;

/** In the order they are shown. */
const FIELDS: Record<Field, string> = {
  type: "What it is",
  message: "Message",
  visited_on: "Day of the visit",
  occurred_on: "Date",
  heard_at: "Time heard (Grenada)",
  from_time: "From (Grenada)",
  to_time: "To (Grenada)",
  place: "Place",
  sound: "What it sounded like",
  frequency: "How often",
  in_footage: "Is the sender in the footage?",
  case_reference: "Police or insurance reference",
  category: "What was lost",
  description: "Description",
  lost_on: "Day it was lost",
  lost_where: "Where it was lost",
  needs: "Help needed",
  organisation: "Company or organisation",
  project: "What will be filmed or photographed",
  places: "Places at the airport",
  company: "Company",
  goods: "Goods",
  pieces: "Pieces",
  weight_kg: "Total weight (kg)",
  min_temperature_c: "Lowest temperature (°C)",
  max_temperature_c: "Highest temperature (°C)",
  airline: "Airline or operator",
  direction: "Flight",
  travel_date: "Day of travel",
  flight_date: "Day of the flight",
  expected_time: "Expected time (Grenada)",
  flight_number: "Flight number",
  start_date: "First day",
  end_date: "Last day",
  people: "Number of people",
  equipment: "Equipment",
  waybill: "Air waybill number",
  reason: "Reason",
  note: "Anything else",
};

const DAYS: ReadonlySet<Field> = new Set<Field>([
  "visited_on",
  "occurred_on",
  "lost_on",
  "travel_date",
  "flight_date",
  "start_date",
  "end_date",
]);

export const CATEGORIES: Record<PropertyCategory, string> = {
  bag: "Bag or luggage",
  clothing: "Clothing",
  document: "Document",
  electronics: "Electronics",
  jewellery: "Jewellery",
  keys: "Keys",
  other: "Something else",
};

export const ITEM_STATES: Record<FoundItemState, string> = {
  stored: "In storage",
  matched: "Matched to a request",
  handed_over: "Handed over",
  disposed: "Disposed of",
};

const CHOICES: Partial<Record<Field, Record<string, string>>> = {
  category: CATEGORIES,
  in_footage: { yes: "Yes", no: "No", unsure: "The sender is not sure" },
  direction: { arriving: "Arriving", departing: "Departing" },
  type: { feedback: "Feedback", compliment: "Compliment" },
  needs: {
    wheelchair: "Wheelchair",
    step_free_boarding: "Boarding or leaving the aircraft without steps",
    guiding: "A person to guide the way",
    communication: "Help with hearing, seeing or speaking to staff",
    other: "Other help",
  },
};

export interface Answer {
  label: string;
  text: string;
}

/** What the sender filled in, field by field; questions left empty are left out. */
export function answersOf(details: Details): Answer[] {
  const given = details as Partial<Record<Field, unknown>>;
  return (Object.keys(FIELDS) as Field[]).flatMap((field) => {
    const value = given[field];
    if (value === undefined || value === null || value === "") return [];
    const words = (one: unknown) =>
      CHOICES[field]?.[String(one)] ?? String(one);
    const text = Array.isArray(value)
      ? value.map(words).join(", ")
      : words(value);
    return [
      { label: FIELDS[field], text: DAYS.has(field) ? longDay(text) : text },
    ];
  });
}
