"use server";

import type { DeductionTypeCreate, TableState } from "@barrelsgd/api-client";
import { deductionKind, tableState } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import {
  addDeductionType,
  addItemRate,
  addScheme,
  addTaxTable,
  enrolEmployee,
  loadPayItems,
  loadStatutoryTables,
  recordBasicPay,
  saveDepartmentDefault,
  saveExportSettings,
  savePayProfile,
  setTableState,
} from "@/lib/hr-payroll-setup";
import {
  loadPayDepartments,
  payFailure,
  wantsCode,
} from "@/lib/hr-payroll-work";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import {
  confirmStepUp,
  parseStepUpCode,
  STEP_UP_MESSAGES,
} from "@/lib/hr-step-up";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { isUuid } from "@/lib/page-query";
import { GL_ACCOUNT } from "@/lib/pay-export-words";
import { parseMinor, percentToFraction } from "@/lib/pay-money";
import {
  isTableKind,
  takesItemRate,
  takesOwnAmount,
} from "@/lib/pay-table-words";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change payroll in this organisation.";
const NOT_CHECKED = "We could not check this just now. Try again.";
/** The form then asks for the code, so that nothing typed is lost. */
const CONFIRM_AGAIN: SetupFormState = {
  code: true,
  message:
    "Not saved: your confirmation has run out. Enter a new code below and save again. To use a passkey, open Pay rates in another tab and confirm there, then save here again with the code left empty.",
  status: "error",
};
const TABLE_MOVED =
  "Not done: this table has changed since you opened the page. Load the page again and look at it once more.";
const SLOW =
  "We got no answer in time, so it may be saved already. Load the page again before you save it once more.";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const HOURS = /^\d{1,3}(?:\.\d{1,2})?$/u;
const TIMES = /^\d{1,3}(?:\.\d{1,3})?$/u;
const MONTH_HOURS = 744;
const NOTE_MIN = 3;
const BANDS_MAX = 20;

/** The fields that every dated entry has, or what is wrong with them. */
interface Dated {
  effective_from: string;
  effective_to: string | null;
}

function readDates(data: FormData): Dated | string {
  const from = formText(data, "effective_from");
  const to = formText(data, "effective_to");
  if (!DAY.test(from) || (to && !DAY.test(to))) {
    return "Give the first day, and the last day if there is one.";
  }
  return to && to < from
    ? "The last day is before the first day."
    : { effective_from: from, effective_to: to || null };
}

/** A code, a name, the dates and where the figures come from. */
function readTable(data: FormData) {
  const code = formText(data, "code");
  const name = formText(data, "name");
  if (!(code && name)) {
    return "Give a code and a name.";
  }
  const dates = readDates(data);
  return typeof dates === "string"
    ? dates
    : {
        ...dates,
        code,
        name,
        source_note: formText(data, "source_note") || null,
      };
}

type Read<Body> = Body | string | typeof CONFIRM_AGAIN;

/**
 * One save of the payroll set-up: the account and the organisation first, then the
 * fields, then the API, which decides who may and checks two-step verification.
 */
async function save<Body>(
  data: FormData,
  {
    done,
    noun,
    read,
    write,
  }: {
    done: string;
    noun: string;
    /** The body, or what to answer: mostly what is wrong with the fields. */
    read: (
      organisationId: string,
      token: string
    ) => Read<Body> | Promise<Read<Body>>;
    write: (token: string, body: Body) => Promise<WriteOutcome<unknown>>;
  }
): Promise<SetupFormState> {
  const opened = await openAction(
    formText(data, "org_slug"),
    "payroll",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, organisation } = opened;
  const typed = formText(data, "step_up_code");
  if (typed) {
    // Its own name: a table has a code too.
    const answer = new FormData();
    answer.set("code", typed);
    const code = parseStepUpCode(answer);
    const result = code
      ? await confirmStepUp(accessToken, code, "view_pay")
      : "malformed";
    if (result !== "verified") {
      return { ...CONFIRM_AGAIN, message: STEP_UP_MESSAGES[result] };
    }
  }
  const body = await read(organisation.id, accessToken);
  if (typeof body === "string") {
    return refused(body);
  }
  if (body === CONFIRM_AGAIN) {
    return CONFIRM_AGAIN;
  }
  const outcome = await write(accessToken, body as Body);
  if (wantsCode(outcome)) {
    return CONFIRM_AGAIN;
  }
  if (!outcome.ok) {
    return refused(
      outcome.reason === "unavailable" ? SLOW : payFailure(outcome, noun)
    );
  }
  revalidatePath(`/${organisation.slug}/payroll`, "layout");
  return { message: done, status: "done" };
}

export async function recordBasicPayAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "The basic pay is saved.",
    noun: "basic pay",
    read: (organisationId) => {
      const person = formText(data, "user_id");
      if (!isUuid(person)) {
        return "Choose the person.";
      }
      const basis = formText(data, "pay_basis");
      if (basis !== "SALARIED" && basis !== "HOURLY") {
        return "Choose how the person is paid.";
      }
      const amount = parseMinor(formText(data, "amount"));
      if (!amount) {
        return "Give the amount in XCD, for example 2500.00.";
      }
      const hours = formText(data, "hours");
      if (
        !HOURS.test(hours) ||
        Number(hours) === 0 ||
        Number(hours) > MONTH_HOURS
      ) {
        return "Give the standard hours a month, for example 173.33.";
      }
      const dates = readDates(data);
      if (typeof dates === "string") {
        return dates;
      }
      const override = formText(data, "calendar_override_reason");
      if (override && override.length < NOTE_MIN) {
        return "Give the reason for the longer pay calendar in 3 characters or more.";
      }
      return {
        ...dates,
        amount_minor: amount,
        calendar_override_reason: override || null,
        organisation_id: organisationId,
        pay_basis: basis,
        reason: formText(data, "reason") || null,
        standard_monthly_hours: hours,
        user_id: person,
      } as const;
    },
    write: recordBasicPay,
  });
}

/** How a pay item is paid: times the hourly rate, or an amount with its guarantee. */
function readRate(data: FormData) {
  if (formText(data, "rate_kind") === "HOURLY_MULTIPLIER") {
    const multiplier = formText(data, "multiplier");
    return TIMES.test(multiplier) && Number(multiplier) > 0
      ? ({ multiplier, rate_kind: "HOURLY_MULTIPLIER" } as const)
      : "Give how many times the hourly rate, for example 1.5.";
  }
  const amount = parseMinor(formText(data, "amount"));
  if (amount === null) {
    return "Give the fixed amount in XCD.";
  }
  const hours = formText(data, "guaranteed_hours");
  const times = formText(data, "guaranteed_multiplier");
  if ((hours && !HOURS.test(hours)) || (times && !TIMES.test(times))) {
    return "Give the guaranteed hours and their multiple as numbers, or leave both empty.";
  }
  if (Boolean(hours) !== Boolean(times)) {
    return "Give both the guaranteed hours and their multiple, or neither.";
  }
  return {
    amount_minor: amount,
    guaranteed_hours: hours || null,
    guaranteed_multiplier: times || null,
    rate_kind: "FIXED_AMOUNT",
  } as const;
}

export async function addItemRateAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "The rate is saved as provisional.",
    noun: "rate",
    read: async (organisationId, token) => {
      const rate = readRate(data);
      if (typeof rate === "string") {
        return rate;
      }
      const dates = readDates(data);
      if (typeof dates === "string") {
        return dates;
      }
      const items = await loadPayItems(token, organisationId);
      if (!items.ok) {
        return items.reason === "unavailable" ? NOT_CHECKED : NO_ACCESS;
      }
      const itemId = formText(data, "pay_item_id");
      if (
        !items.data.data.some(
          (item) => item.id === itemId && takesItemRate(item)
        )
      ) {
        return "Choose a pay item of this organisation.";
      }
      return {
        ...rate,
        ...dates,
        pay_item_id: itemId,
        source_reference: formText(data, "source_reference") || null,
      };
    },
    write: addItemRate,
  });
}

/** The bands, lowest first. Only the last has no width. */
function readBands(data: FormData) {
  const widths = data.getAll("band_width").map(String);
  const rates = data.getAll("band_rate").map(String);
  if (rates.length === 0 || rates.length > BANDS_MAX) {
    return `Give 1 to ${BANDS_MAX} bands.`;
  }
  const bands: { rate: string; width_minor: number | null }[] = [];
  for (const [index, text] of rates.entries()) {
    const rate = percentToFraction(text);
    if (rate === null) {
      return `Band ${index + 1} needs a rate from 0 to 100 percent.`;
    }
    const last = index === rates.length - 1;
    const width = last ? null : parseMinor(widths[index] ?? "");
    if (!(last || width)) {
      return `Band ${index + 1} needs a width in XCD above zero.`;
    }
    bands.push({ rate, width_minor: width });
  }
  return bands;
}

export async function addTaxTableAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "The income tax table is saved as provisional.",
    noun: "income tax table",
    read: (organisationId) => {
      const table = readTable(data);
      if (typeof table === "string") {
        return table;
      }
      const allowance = parseMinor(formText(data, "allowance"));
      if (allowance === null) {
        return "Give the annual allowance in XCD.";
      }
      const bands = readBands(data);
      return typeof bands === "string"
        ? bands
        : {
            ...table,
            annual_allowance_minor: allowance,
            bands,
            deduct_social_insurance: false,
            method: "ANNUALISED" as const,
            organisation_id: organisationId,
          };
    },
    write: addTaxTable,
  });
}

export async function addSchemeAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "The social insurance table is saved as provisional.",
    noun: "social insurance table",
    read: (organisationId) => {
      const table = readTable(data);
      if (typeof table === "string") {
        return table;
      }
      const employee = percentToFraction(formText(data, "employee_rate"));
      const employer = percentToFraction(formText(data, "employer_rate"));
      if (employee === null || employer === null) {
        return "Give both rates from 0 to 100 percent.";
      }
      const monthly = parseMinor(formText(data, "monthly_ceiling"));
      const weekly = parseMinor(formText(data, "weekly_ceiling"));
      if (monthly === null || weekly === null) {
        return "Give the monthly and the weekly ceiling in XCD.";
      }
      return {
        ...table,
        employee_rate: employee,
        employer_rate: employer,
        monthly_ceiling_minor: monthly,
        organisation_id: organisationId,
        weekly_ceiling_minor: weekly,
      };
    },
    write: addScheme,
  });
}

type Share = Pick<
  DeductionTypeCreate,
  | "kind"
  | "employee_amount_minor"
  | "employee_rate"
  | "employee_share"
  | "employer_rate"
  | "premium_minor"
>;

/** What each kind of deduction needs, and nothing of the other kinds. */
function readShare(data: FormData): Share | string {
  const kind = formText(data, "kind");
  if (!Object.hasOwn(deductionKind, kind)) {
    return "Choose how the deduction is worked out.";
  }
  if (kind === "FIXED") {
    const amount = parseMinor(formText(data, "employee_amount"));
    return amount === null
      ? "Give what the employee pays in XCD."
      : { employee_amount_minor: amount, kind };
  }
  if (kind === "SPLIT_PREMIUM") {
    const premium = parseMinor(formText(data, "premium"));
    const share = percentToFraction(formText(data, "employee_share"));
    return premium === null || share === null
      ? "Give the premium in XCD and the employee's share in percent."
      : { employee_share: share, kind, premium_minor: premium };
  }
  const employee = percentToFraction(formText(data, "employee_rate"));
  const employer = percentToFraction(formText(data, "employer_rate"));
  return employee === null || employer === null
    ? "Give both rates from 0 to 100 percent."
    : {
        employee_rate: employee,
        employer_rate: employer,
        kind: kind as Share["kind"],
      };
}

export async function addDeductionTypeAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "The deduction is saved as provisional.",
    noun: "deduction",
    read: (organisationId) => {
      const table = readTable(data);
      if (typeof table === "string") {
        return table;
      }
      const share = readShare(data);
      return typeof share === "string"
        ? share
        : { ...table, ...share, organisation_id: organisationId };
    },
    write: addDeductionType,
  });
}

/** Why somebody can't have an amount of their own for this deduction, or null. */
async function ownAmountProblem(
  token: string,
  organisationId: string,
  typeId: string
): Promise<string | typeof CONFIRM_AGAIN | null> {
  const tables = await loadStatutoryTables(token, organisationId);
  if (!tables.ok) {
    return tables.reason === "step-up" ? CONFIRM_AGAIN : NOT_CHECKED;
  }
  const type = tables.data.deduction_types.find((row) => row.id === typeId);
  return takesOwnAmount(type?.kind)
    ? null
    : "An own amount counts only for a fixed deduction. Leave it empty.";
}

export async function enrolEmployeeAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "Saved. It is taken once the person confirms it under My deductions.",
    noun: "employee deduction",
    read: async (organisationId, token) => {
      const person = formText(data, "user_id");
      const type = formText(data, "deduction_type_id");
      if (!(isUuid(person) && isUuid(type))) {
        return "Choose the person and the deduction.";
      }
      const dates = readDates(data);
      if (typeof dates === "string") {
        return dates;
      }
      const amount = formText(data, "amount");
      const minor = amount ? parseMinor(amount) : null;
      if (amount && minor === null) {
        return "Give an amount in XCD, for example 150.50, or leave it empty.";
      }
      const reference = formText(data, "authorisation_reference");
      if (reference.length < NOTE_MIN) {
        return "Give the reference of the person's signed authorisation, 3 characters or more. It cannot be added later.";
      }
      const problem =
        minor === null
          ? null
          : await ownAmountProblem(token, organisationId, type);
      return (
        problem ?? {
          ...dates,
          authorisation_reference: reference,
          deduction_type_id: type,
          employee_amount_minor: minor,
          organisation_id: organisationId,
          user_id: person,
        }
      );
    },
    write: enrolEmployee,
  });
}

export async function setTableStateAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "The new state is saved.",
    noun: "table",
    read: async (organisationId, token) => {
      const kind = formText(data, "kind");
      const state = formText(data, "rule_state");
      if (!(isTableKind(kind) && Object.hasOwn(tableState, state))) {
        return "Choose the new state.";
      }
      const note = formText(data, "note");
      if (note.length < NOTE_MIN) {
        return "Say where the figures are confirmed, in 3 characters or more.";
      }
      const tables = await loadStatutoryTables(token, organisationId);
      if (!tables.ok) {
        return tables.reason === "step-up" ? CONFIRM_AGAIN : NOT_CHECKED;
      }
      const { deduction_types, social_insurance, tax_tables } = tables.data;
      const rows = {
        deduction: deduction_types,
        "social-insurance": social_insurance,
        tax: tax_tables,
      }[kind];
      const id = formText(data, "table_id");
      const now = rows.find((row) => row.id === id)?.rule_state;
      return now && now === formText(data, "state_now")
        ? { id, kind, note, rule_state: state as TableState }
        : TABLE_MOVED;
    },
    write: (token, { id, kind, ...body }) =>
      setTableState(token, kind, id, body),
  });
}

export async function savePayProfileAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "The pay profile is saved.",
    noun: "pay profile",
    read: (organisationId) => {
      const person = formText(data, "user_id");
      const calendar = formText(data, "calendar_id");
      if (!isUuid(person) || (calendar && !isUuid(calendar))) {
        return "Choose the pay calendar from the list.";
      }
      const shift = formText(data, "shift_worker");
      const reason = formText(data, "calendar_override_reason");
      if (reason && reason.length < NOTE_MIN) {
        return "Give the reason in 3 characters or more, or leave it empty.";
      }
      return {
        body: {
          calendar_id: calendar || null,
          calendar_override_reason: reason || null,
          organisation_id: organisationId,
          payroll_reference: formText(data, "payroll_reference") || null,
          shift_worker: shift ? shift === "yes" : null,
        },
        person,
      };
    },
    write: (token, { body, person }) => savePayProfile(token, person, body),
  });
}

export async function saveDepartmentDefaultAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "Saved.",
    noun: "department",
    read: async (organisationId, token) => {
      const departments = await loadPayDepartments(token, organisationId);
      if (!departments.ok) {
        return departments.reason === "unavailable" ? NOT_CHECKED : NO_ACCESS;
      }
      const id = formText(data, "department_id");
      return departments.data.data.some((row) => row.department_id === id)
        ? { id, shiftWorkers: data.has("shift_worker_default") }
        : "Choose a department of this organisation.";
    },
    write: (token, { id, shiftWorkers }) =>
      saveDepartmentDefault(token, id, shiftWorkers),
  });
}

export async function saveExportSettingsAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  return await save(data, {
    done: "The export settings are saved.",
    noun: "export settings",
    read: (organisationId) => {
      const columns = data.getAll("bank_columns").map(String);
      if (columns.length === 0) {
        return "Choose at least one column for the bank file.";
      }
      return {
        bank_columns: columns,
        gl_accounts: Object.fromEntries(
          Object.keys(GL_ACCOUNT).map((key) => [key, formText(data, key)])
        ),
        organisation_id: organisationId,
      };
    },
    write: saveExportSettings,
  });
}
