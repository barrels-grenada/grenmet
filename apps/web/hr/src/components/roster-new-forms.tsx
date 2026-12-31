"use client";

import type { RosterGridPreview } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId, useState } from "react";
import {
  createRosterMonthAction,
  importRosterAction,
} from "@/app/[orgSlug]/roster/new/actions";
import { AccountForm } from "@/components/account-form";
import { RuleReason } from "@/components/rule-reason";
import {
  CheckboxField,
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import type { RosterImportState, RosterMonth } from "@/lib/roster-month";
import {
  ROSTER_FILE_LIMIT_BYTES,
  ROSTER_FILE_TOO_LARGE,
} from "@/lib/roster-month";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

const IDLE: RosterImportState = { message: "", status: "idle" };
const BUTTON_CLASS = "min-h-11 w-fit aria-disabled:opacity-50";

/** How many unknown names or wrong codes are listed at once. */
const SHOWN = 20;

interface Props {
  departmentId: string;
  /** The month that is chosen first. */
  month: string;
  months: RosterMonth[];
  orgSlug: string;
}

function MonthField({
  id,
  month,
  months,
}: { id: string } & Omit<Props, "departmentId" | "orgSlug">) {
  return (
    <label className="space-y-1" htmlFor={`${id}-month`}>
      <span>Month</span>
      <select
        className={SELECT_CLASS}
        defaultValue={month}
        id={`${id}-month`}
        name="month"
      >
        {months.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function NewRosterForm({ departmentId, month, months, orgSlug }: Props) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    createRosterMonthAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label="Start an empty roster"
      className="grid max-w-md gap-4 text-sm"
      state={state}
    >
      <HiddenFields
        values={{ department_id: departmentId, org_slug: orgSlug }}
      />
      <MonthField id={id} month={month} months={months} />
      <Button
        className={BUTTON_CLASS}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
      >
        Start the roster
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

function List({ items, label }: { items: string[]; label: string }) {
  return items.length > 0 ? (
    <div>
      <p className="font-medium">{label}</p>
      <ul className="list-disc pl-5">
        {items.slice(0, SHOWN).map((item) => (
          <li className="wrap-anywhere" key={item}>
            {item}
          </li>
        ))}
      </ul>
      {items.length > SHOWN ? <p>And {items.length - SHOWN} more.</p> : null}
    </div>
  ) : null;
}

function Preview({ preview }: { preview: RosterGridPreview }) {
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <p>
        {preview.matched_people} of {preview.total_people} people found,{" "}
        {preview.total_assignments} shifts.
      </p>
      <List
        items={preview.unmatched_names}
        label="Names that are not in this department"
      />
      <List items={preview.errors} label="To repair in the file" />
    </div>
  );
}

/** Look at a roster file first, then import the same file. */
export function ImportRosterForm({
  departmentId,
  month,
  months,
  orgSlug,
}: Props) {
  const id = useId();
  const { form, pending, state } = useKeptForm(importRosterAction, IDLE);
  const [changedSince, setChangedSince] = useState<RosterImportState>();
  const [tooLarge, setTooLarge] = useState(false);
  const changed = changedSince === state;
  const mayImport = !changed && Boolean(state.preview?.can_import);
  let feedback: RosterImportState = state;
  if (tooLarge) {
    feedback = { message: ROSTER_FILE_TOO_LARGE, status: "error" };
  } else if (changed && state.preview) {
    feedback = {
      message: "Check the file again before you import it.",
      status: "idle",
    };
  }
  return (
    <AccountForm
      {...form}
      aria-label="Import a roster file"
      className="grid max-w-md gap-4 text-sm"
      onChange={(event) => {
        const { target } = event;
        // Whether to publish and the reason do not change what was checked.
        if (
          target instanceof HTMLElement &&
          ["file", "month"].includes(target.getAttribute("name") ?? "")
        ) {
          setChangedSince(state);
          setTooLarge(false);
        }
      }}
      onSubmit={(event) => {
        const input = event.currentTarget.elements.namedItem("file");
        const file = input instanceof HTMLInputElement && input.files?.[0];
        if (file && file.size > ROSTER_FILE_LIMIT_BYTES) {
          event.preventDefault();
          setTooLarge(true);
        } else {
          form.onSubmit(event);
        }
      }}
      state={state}
    >
      <HiddenFields
        values={{ department_id: departmentId, org_slug: orgSlug }}
      />
      <MonthField id={id} month={state.month ?? month} months={months} />
      <label className="space-y-1" htmlFor={`${id}-file`}>
        <span>Roster file (CSV)</span>
        <Input
          accept=".csv,text/csv"
          aria-describedby={`${id}-file-help`}
          className="min-h-11"
          id={`${id}-file`}
          name="file"
          required
          type="file"
        />
      </label>
      <p className="text-muted-foreground -mt-2" id={`${id}-file-help`}>
        The first line reads name, then the day numbers: name,1,2,3. Below it,
        one line for each person with a shift code for each day. Write a person
        as on the printed roster (J. Smith) or with their username. Shifts that
        are already on the roster for the same person and day are replaced.
      </p>
      <CheckboxField
        defaultChecked={state.publish}
        id={`${id}-publish`}
        name="publish"
      >
        Publish it straight away. Staff on it are told.
      </CheckboxField>
      {changed || tooLarge ? null : (
        <RuleReason
          id={id}
          label="Reason for importing it all the same"
          state={state}
        />
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          className={BUTTON_CLASS}
          disabled={pending}
          focusableWhenDisabled
          name="intent"
          type="submit"
          value="check"
          variant="outline"
        >
          Check the file
        </Button>
        {mayImport ? (
          <Button
            className={BUTTON_CLASS}
            disabled={pending}
            focusableWhenDisabled
            name="intent"
            type="submit"
            value="import"
          >
            Import it
          </Button>
        ) : null}
      </div>
      {state.rules?.length && !(changed || tooLarge) ? null : (
        <SetupMessage state={feedback} />
      )}
      {state.preview && !changed ? <Preview preview={state.preview} /> : null}
    </AccountForm>
  );
}
