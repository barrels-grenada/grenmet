import type { RequestKind } from "@barrelsgd/api-client";

export interface Option {
  label: string;
  value: string;
}

/** One question of a form. `name` is the field's name in the API. */
export interface RequestField {
  hint?: string;
  label: string;
  name: string;
  options?: readonly Option[];
  /** Said under the field when the answer cannot be used. */
  problem: string;
  required?: boolean;
  type:
    | "checks"
    | "coming-date"
    | "email"
    | "number"
    | "past-date"
    | "select"
    | "tel"
    | "text"
    | "textarea"
    | "time";
}

export interface RequestForm {
  dek: string;
  fields: readonly RequestField[];
  kind: RequestKind;
  /** Shown above the questions. */
  notice?: string;
  slug: string;
  title: string;
}

const DIRECTION: RequestField = {
  name: "direction",
  label: "Is the flight arriving or departing?",
  type: "select",
  required: true,
  problem: "Choose arriving or departing.",
  options: [
    { value: "arriving", label: "Arriving in Grenada" },
    { value: "departing", label: "Departing from Grenada" },
  ],
};

const FLIGHT_NUMBER: RequestField = {
  name: "flight_number",
  label: "Flight number",
  type: "text",
  required: true,
  hint: "Letters and numbers only.",
  problem: "Enter the flight number, 2 to 10 letters and numbers.",
};

const START_DATE: RequestField = {
  name: "start_date",
  label: "First day",
  type: "coming-date",
  required: true,
  problem: "Enter a day from today up to one year ahead.",
};

const END_DATE: RequestField = {
  name: "end_date",
  label: "Last day",
  type: "coming-date",
  required: true,
  problem: "Enter the first day or a later one, up to one year ahead.",
};

/**
 * The forms, in the order of the Requests page. The kinds and their fields are
 * fixed in the API (`src/requests/kinds.py`); the words are here. Which forms are
 * open is the airport's choice and comes from the API.
 */
export const REQUEST_FORMS: readonly RequestForm[] = [
  {
    kind: "lost_property",
    slug: "lost-property",
    title: "Lost property",
    dek: "Tell us about something you lost in the terminal or on the airport grounds.",
    notice:
      "For checked bags, or items left on board an aircraft, please contact your airline.",
    fields: [
      {
        name: "category",
        label: "What did you lose?",
        type: "select",
        required: true,
        problem: "Choose the kind of item.",
        options: [
          { value: "bag", label: "Bag or luggage" },
          { value: "clothing", label: "Clothing" },
          { value: "document", label: "Document" },
          { value: "electronics", label: "Electronics" },
          { value: "jewellery", label: "Jewellery" },
          { value: "keys", label: "Keys" },
          { value: "other", label: "Something else" },
        ],
      },
      {
        name: "description",
        label: "Description",
        type: "textarea",
        required: true,
        hint: "Colour, brand and marks. Leave out card, passport and other document numbers.",
        problem: "Describe the item in 5 to 500 characters.",
      },
      {
        name: "lost_on",
        label: "Day you lost it",
        type: "past-date",
        required: true,
        problem: "Enter today or a day in the past year.",
      },
      {
        name: "lost_where",
        label: "Where you think you lost it",
        type: "text",
        required: true,
        problem: "Tell us the place in 2 to 200 characters.",
      },
      { ...FLIGHT_NUMBER, required: false },
    ],
  },
  {
    kind: "assistance",
    slug: "passenger-assistance",
    title: "Passenger assistance",
    dek: "Tell us what kind of help a passenger needs at the airport.",
    notice:
      "Please also tell your airline. Tell us only which help is needed: do not describe a health condition or a diagnosis.",
    fields: [
      {
        name: "needs",
        label: "Which help is needed?",
        type: "checks",
        required: true,
        problem: "Choose at least one kind of help.",
        options: [
          { value: "wheelchair", label: "Wheelchair" },
          {
            value: "step_free_boarding",
            label: "Boarding or leaving the aircraft without steps",
          },
          { value: "guiding", label: "A person to guide the way" },
          {
            value: "communication",
            label: "Help with hearing, seeing or speaking to staff",
          },
          { value: "other", label: "Other help" },
        ],
      },
      DIRECTION,
      {
        name: "travel_date",
        label: "Day of travel",
        type: "coming-date",
        required: true,
        problem: "Enter a day from today up to one year ahead.",
      },
      FLIGHT_NUMBER,
      {
        name: "note",
        label: "Anything else about the help",
        type: "textarea",
        hint: "At most 200 characters. No health details, please.",
        problem: "Use at most 200 characters.",
      },
    ],
  },
  {
    kind: "feedback",
    slug: "feedback",
    title: "Feedback or compliment",
    dek: "Tell us what went well at the airport, or what could be better.",
    fields: [
      {
        name: "type",
        label: "What would you like to send?",
        type: "select",
        required: true,
        problem: "Choose feedback or a compliment.",
        options: [
          { value: "feedback", label: "Feedback" },
          { value: "compliment", label: "A compliment" },
        ],
      },
      {
        name: "message",
        label: "Your message",
        type: "textarea",
        required: true,
        problem: "Write 10 to 2,000 characters.",
      },
      {
        name: "visited_on",
        label: "Day of your visit",
        type: "past-date",
        problem: "Enter today or a day in the past year.",
      },
    ],
  },
  {
    kind: "filming",
    slug: "filming-photography",
    title: "Filming and photography",
    dek: "Ask to film or take photographs at the airport.",
    notice:
      "Sending this form is a request. Please wait for our decision before you make plans.",
    fields: [
      {
        name: "organisation",
        label: "Company or organisation",
        type: "text",
        problem: "Use at most 200 characters.",
      },
      {
        name: "project",
        label: "What will you film or photograph, and for what?",
        type: "textarea",
        required: true,
        problem: "Describe it in 10 to 1,000 characters.",
      },
      {
        name: "places",
        label: "Places at the airport",
        type: "text",
        required: true,
        problem: "Name the places in 2 to 300 characters.",
      },
      START_DATE,
      END_DATE,
      {
        name: "people",
        label: "Number of people",
        type: "number",
        required: true,
        problem: "Enter a whole number from 1 to 500.",
      },
      {
        name: "equipment",
        label: "Equipment",
        type: "text",
        problem: "Use at most 300 characters.",
      },
    ],
  },
  {
    kind: "late_opening",
    slug: "late-opening",
    title: "Late opening",
    dek: "For airlines: ask for the airport to stay open for a late flight.",
    notice:
      "Sending this form is a request. The airport stays open only once we have agreed to it.",
    fields: [
      {
        name: "airline",
        label: "Airline or operator",
        type: "text",
        required: true,
        problem: "Enter the airline in 2 to 120 characters.",
      },
      FLIGHT_NUMBER,
      DIRECTION,
      {
        name: "flight_date",
        label: "Day of the flight",
        type: "coming-date",
        required: true,
        problem: "Enter a day from today up to one year ahead.",
      },
      {
        name: "expected_time",
        label: "Expected time",
        type: "time",
        required: true,
        hint: "Grenada time.",
        problem: "Enter the time, for example 23:40.",
      },
      {
        name: "reason",
        label: "Reason",
        type: "textarea",
        required: true,
        problem: "Give the reason in 5 to 500 characters.",
      },
    ],
  },
  {
    kind: "cold_storage",
    slug: "cold-storage",
    title: "Cold storage",
    dek: "For cargo: ask whether goods can be kept cold at the airport.",
    notice:
      "Sending this form is a request. Please wait for our decision before you send goods.",
    fields: [
      {
        name: "company",
        label: "Company",
        type: "text",
        required: true,
        problem: "Enter the company in 2 to 200 characters.",
      },
      {
        name: "goods",
        label: "Goods",
        type: "text",
        required: true,
        problem: "Name the goods in 3 to 300 characters.",
      },
      {
        name: "pieces",
        label: "Number of pieces",
        type: "number",
        required: true,
        problem: "Enter a whole number from 1 to 100,000.",
      },
      {
        name: "weight_kg",
        label: "Total weight in kilograms",
        type: "number",
        required: true,
        problem: "Enter whole kilograms from 1 to 200,000.",
      },
      {
        name: "min_temperature_c",
        label: "Lowest temperature in °C",
        type: "number",
        required: true,
        problem: "Enter a whole number from -80 to 40.",
      },
      {
        name: "max_temperature_c",
        label: "Highest temperature in °C",
        type: "number",
        required: true,
        problem: "Enter the lowest temperature or a higher one, up to 40.",
      },
      START_DATE,
      END_DATE,
      {
        name: "waybill",
        label: "Air waybill number",
        type: "text",
        problem: "Use at most 40 characters.",
      },
    ],
  },
];

export function requestFormBySlug(slug: string): RequestForm | undefined {
  return REQUEST_FORMS.find((form) => form.slug === slug);
}
