"use client";

import type {
  EmployeePayProfilePublic,
  PayItemPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import {
  addPayLineAction,
  changePayPeriodAction,
  createPayCalendarAction,
  openPayPeriodAction,
  removePayLineAction,
  returnPayPeriodAction,
} from "@/app/[orgSlug]/payroll/actions";
import { AccountForm } from "@/components/account-form";
import { ConfirmField } from "@/components/pay-setup-fields";
import {
  CheckboxField,
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

const FORM_CLASS = "grid max-w-md gap-4 text-sm";
const BUTTON_CLASS = "min-h-11 w-fit aria-disabled:opacity-50";
const FIELD_CLASS = "space-y-1";

/** The period a form is about, and when it was last sent for approval. */
export interface PeriodRef {
  orgSlug: string;
  periodId: string;
  sentAt: string;
  workflowInstanceId?: string;
}

function PeriodFields({ period }: { period: PeriodRef }) {
  return (
    <HiddenFields
      values={{
        org_slug: period.orgSlug,
        period_id: period.periodId,
        sent_at: period.sentAt,
        workflow_instance_id: period.workflowInstanceId ?? "",
      }}
    />
  );
}

export function PayCalendarForm({
  departments,
  orgSlug,
}: {
  departments: { id: string; name: string }[];
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    createPayCalendarAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label="Make a pay calendar"
      className={FORM_CLASS}
      state={state}
    >
      <HiddenFields values={{ org_slug: orgSlug }} />
      <label className={FIELD_CLASS} htmlFor={`${id}-name`}>
        <span>Name</span>
        <Input
          className="min-h-11"
          defaultValue="Pay calendar"
          id={`${id}-name`}
          maxLength={120}
          name="name"
          required
        />
      </label>
      <label className={FIELD_CLASS} htmlFor={`${id}-department`}>
        <span>Department that approves payroll</span>
        <select
          className={SELECT_CLASS}
          defaultValue=""
          id={`${id}-department`}
          name="department_id"
          required
        >
          <option value="">Choose</option>
          {departments.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <label className={FIELD_CLASS} htmlFor={`${id}-frequency`}>
        <span>How often people are paid</span>
        <select
          className={SELECT_CLASS}
          defaultValue=""
          id={`${id}-frequency`}
          name="frequency"
        >
          <option value="">As usual in this organisation</option>
          <option value="FORTNIGHTLY">Every two weeks</option>
          <option value="MONTHLY">Every calendar month</option>
        </select>
      </label>
      <label className={FIELD_CLASS} htmlFor={`${id}-anchor`}>
        <span>First day of one pay fortnight (only for every two weeks)</span>
        <Input
          className="min-h-11"
          id={`${id}-anchor`}
          name="anchor_date"
          type="date"
        />
      </label>
      <Button
        className={BUTTON_CLASS}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
      >
        Make the calendar
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

export function OpenPeriodForm({
  calendars,
  orgSlug,
}: {
  calendars: {
    fortnightly: boolean;
    id: string;
    name: string;
    start: string;
  }[];
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    openPayPeriodAction,
    SETUP_FORM_IDLE
  );
  const [chosen, setChosen] = useState(calendars[0]?.id ?? "");
  const calendar = calendars.find((item) => item.id === chosen);
  return (
    <AccountForm
      {...form}
      aria-label="Open a pay period"
      className={FORM_CLASS}
      state={state}
    >
      <HiddenFields values={{ org_slug: orgSlug }} />
      <label className={FIELD_CLASS} htmlFor={`${id}-calendar`}>
        <span>Pay calendar</span>
        <select
          className={SELECT_CLASS}
          id={`${id}-calendar`}
          name="calendar_id"
          onChange={(event) => setChosen(event.target.value)}
          value={chosen}
        >
          {calendars.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <label className={FIELD_CLASS} htmlFor={`${id}-start`}>
        <span>First day</span>
        <Input
          className="min-h-11"
          defaultValue={calendar?.start}
          id={`${id}-start`}
          key={chosen}
          name="start_date"
          required
          type="date"
        />
      </label>
      <p className="text-muted-foreground">
        {calendar?.fortnightly
          ? "The period is 14 days long."
          : "The period ends with that month."}
      </p>
      <Button
        className={BUTTON_CLASS}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
      >
        Open the period
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** One change of a period: a sentence, a tick when it locks something, and the button. */
export function PeriodChangeForm({
  change,
  children,
  label,
  period,
  quiet = false,
  tick,
  warningVersion,
}: {
  change: string;
  /** What the change does. */
  children: ReactNode;
  label: string;
  period: PeriodRef;
  quiet?: boolean;
  tick?: string;
  warningVersion?: string | null;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    changePayPeriodAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label={label}
      className="grid max-w-xl gap-2 text-sm"
      state={state}
    >
      <PeriodFields period={period} />
      <HiddenFields values={{ change }} />
      <p className="text-muted-foreground">{children}</p>
      {tick ? (
        <CheckboxField id={`${id}-sure`} name="sure">
          {tick}
        </CheckboxField>
      ) : null}
      {warningVersion ? (
        <>
          <HiddenFields values={{ warning_version: warningVersion }} />
          <CheckboxField id={`${id}-warnings`} name="warnings_checked">
            I reviewed the pay warnings
          </CheckboxField>
        </>
      ) : null}
      <ConfirmField state={state} />
      <Button
        className={BUTTON_CLASS}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
        variant={quiet ? "outline" : "default"}
      >
        {pending ? "Working…" : label}
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

export function ReturnPeriodForm({ period }: { period: PeriodRef }) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    returnPayPeriodAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label="Return to the preparer"
      className={FORM_CLASS}
      state={state}
    >
      <PeriodFields period={period} />
      <label className={FIELD_CLASS} htmlFor={`${id}-comments`}>
        <span>What the preparer must correct</span>
        <textarea
          className="border-input bg-background block w-full rounded-md border px-3 py-2 text-base sm:text-sm"
          id={`${id}-comments`}
          maxLength={500}
          name="comments"
          required
          rows={3}
        />
      </label>
      <Button
        className={BUTTON_CLASS}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
        variant="outline"
      >
        Return to the preparer
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

export function AddPayLineForm({
  items,
  people,
  period,
}: {
  items: Pick<PayItemPublic, "id" | "name" | "rule_state" | "unit">[];
  people: Pick<
    EmployeePayProfilePublic,
    "employee_name" | "employee_number" | "user_id"
  >[];
  period: PeriodRef;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    addPayLineAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label="Add a line by hand"
      className={FORM_CLASS}
      state={state}
    >
      <PeriodFields period={period} />
      <label className={FIELD_CLASS} htmlFor={`${id}-person`}>
        <span>Person</span>
        <select
          className={SELECT_CLASS}
          defaultValue=""
          id={`${id}-person`}
          name="user_id"
          required
        >
          <option value="">Choose</option>
          {people.map((person) => (
            <option key={person.user_id} value={person.user_id}>
              {person.employee_name}
              {person.employee_number ? ` (${person.employee_number})` : ""}
            </option>
          ))}
        </select>
      </label>
      <label className={FIELD_CLASS} htmlFor={`${id}-item`}>
        <span>Pay item</span>
        <select
          className={SELECT_CLASS}
          defaultValue=""
          id={`${id}-item`}
          name="pay_item_id"
          required
        >
          <option value="">Choose</option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.unit === "HOURS" ? "in hours" : "a count"}
              {item.rule_state === "PROVISIONAL" ? ", provisional" : ""})
            </option>
          ))}
        </select>
      </label>
      <label className={FIELD_CLASS} htmlFor={`${id}-quantity`}>
        <span>Hours or count</span>
        <Input
          className="min-h-11"
          id={`${id}-quantity`}
          inputMode="decimal"
          name="quantity"
          required
        />
      </label>
      <label className={FIELD_CLASS} htmlFor={`${id}-day`}>
        <span>Date (optional)</span>
        <Input
          className="min-h-11"
          id={`${id}-day`}
          name="work_date"
          type="date"
        />
      </label>
      <label className={FIELD_CLASS} htmlFor={`${id}-reason`}>
        <span>Reason</span>
        <Input
          className="min-h-11"
          id={`${id}-reason`}
          maxLength={500}
          name="reason"
          required
        />
      </label>
      <Button
        className={BUTTON_CLASS}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
      >
        Add the line
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

export function RemovePayLineForm({
  lineId,
  page,
  period,
  what,
}: {
  lineId: string;
  page: number;
  period: PeriodRef;
  /** The line in words, for a screen reader. */
  what: string;
}) {
  const { form, pending, state } = useKeptForm(
    removePayLineAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm {...form} aria-label={`Remove ${what}`} state={state}>
      <PeriodFields period={period} />
      <HiddenFields values={{ line_id: lineId, page: String(page) }} />
      <Button
        className={BUTTON_CLASS}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
        variant="outline"
      >
        Remove<span className="sr-only"> {what}</span>
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** A plain post to a route that answers with the file, or comes back with a reason. */
export function PayFileForm({
  address,
  children,
  label,
}: {
  address: string;
  children: ReactNode;
  label: string;
}) {
  return (
    <AccountForm
      action={address}
      aria-label={label}
      className="grid max-w-xl gap-2 text-sm"
      method="post"
      state={SETUP_FORM_IDLE}
    >
      <p className="text-muted-foreground">{children}</p>
      <Button className={BUTTON_CLASS} type="submit" variant="outline">
        {label}
      </Button>
    </AccountForm>
  );
}
