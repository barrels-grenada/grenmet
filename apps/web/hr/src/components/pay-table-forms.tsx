"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useState } from "react";
import {
  addDeductionTypeAction,
  addSchemeAction,
  addTaxTableAction,
  enrolEmployeeAction,
  setTableStateAction,
} from "@/app/[orgSlug]/payroll/setup-actions";
import type { Choice } from "@/components/pay-setup-fields";
import {
  AddPanel,
  CHOOSE,
  DateFields,
  FigureField,
  PayField,
  PaySelect,
  PaySetupForm,
} from "@/components/pay-setup-fields";
import type { TableKind } from "@/lib/pay-table-words";
import { DEDUCTION_KIND } from "@/lib/pay-table-words";

const LAST_DAY =
  "Give the last day if you know it: it cannot be added later, and a second table with the same code cannot start before it.";
const BANDS_MAX = 20;
const FIRST_KIND = "PERCENT_OF_BASIC";

function NameFields() {
  return (
    <>
      <PayField
        label="Code, for example PAYE"
        maxLength={40}
        name="code"
        required
      />
      <PayField label="Name" maxLength={120} name="name" required />
    </>
  );
}

function SourceFields() {
  return (
    <>
      <DateFields hint={LAST_DAY} />
      <PayField
        label="Where the figures come from (optional)"
        maxLength={500}
        name="source_note"
      />
      <p className="text-muted-foreground">
        Saved as provisional: it can be used for a preview, and somebody else
        confirms it before pay is issued.
      </p>
    </>
  );
}

/** Bands from the lowest up. The last one has no width: it takes the rest. */
function BandFields() {
  const [keys, setKeys] = useState([0]);
  return (
    <fieldset className="space-y-3">
      <legend className="font-medium">Bands, lowest first</legend>
      {keys.map((key, index) => {
        const last = index === keys.length - 1;
        return (
          <div className="flex flex-wrap items-end gap-3" key={key}>
            <div className="min-w-32 flex-1">
              {last ? (
                <>
                  <input name="band_width" type="hidden" value="" />
                  <p className="flex min-h-11 items-center">
                    {keys.length === 1 ? "Everything" : "The rest"}
                  </p>
                </>
              ) : (
                <FigureField
                  label={`Band ${index + 1} width (XCD)`}
                  name="band_width"
                  required
                />
              )}
            </div>
            <div className="min-w-24 flex-1">
              <FigureField
                label={`Band ${index + 1} rate (%)`}
                name="band_rate"
                required
              />
            </div>
            {keys.length > 1 ? (
              <Button
                aria-label={`Remove band ${index + 1}`}
                className="min-h-11"
                onClick={() => setKeys(keys.filter((other) => other !== key))}
                type="button"
                variant="outline"
              >
                Remove
              </Button>
            ) : null}
          </div>
        );
      })}
      {keys.length < BANDS_MAX ? (
        <Button
          className="min-h-11"
          onClick={() => setKeys([...keys, Math.max(...keys) + 1])}
          type="button"
          variant="outline"
        >
          Add a band
        </Button>
      ) : null}
    </fieldset>
  );
}

export function TaxTableForm({ orgSlug }: { orgSlug: string }) {
  return (
    <AddPanel title="Add an income tax table">
      <PaySetupForm
        action={addTaxTableAction}
        label="Save the income tax table"
        orgSlug={orgSlug}
      >
        <NameFields />
        <FigureField label="Annual allowance (XCD)" name="allowance" required />
        <BandFields />
        <SourceFields />
      </PaySetupForm>
    </AddPanel>
  );
}

function RateFields() {
  return (
    <>
      <FigureField label="Employee pays (%)" name="employee_rate" required />
      <FigureField label="Employer pays (%)" name="employer_rate" required />
    </>
  );
}

export function SchemeForm({ orgSlug }: { orgSlug: string }) {
  return (
    <AddPanel title="Add a social insurance table">
      <PaySetupForm
        action={addSchemeAction}
        label="Save the social insurance table"
        orgSlug={orgSlug}
      >
        <NameFields />
        <RateFields />
        <FigureField
          label="Most pay counted in a month (XCD)"
          name="monthly_ceiling"
          required
        />
        <FigureField
          label="Most pay counted in a week (XCD)"
          name="weekly_ceiling"
          required
        />
        <SourceFields />
      </PaySetupForm>
    </AddPanel>
  );
}

export function DeductionTypeForm({ orgSlug }: { orgSlug: string }) {
  const [kind, setKind] = useState(FIRST_KIND);
  return (
    <AddPanel title="Add a deduction">
      <PaySetupForm
        action={addDeductionTypeAction}
        label="Save the deduction"
        onReset={() => setKind(FIRST_KIND)}
        orgSlug={orgSlug}
      >
        <NameFields />
        <PaySelect
          choices={Object.entries(DEDUCTION_KIND).map(([value, label]) => ({
            label,
            value,
          }))}
          defaultValue={FIRST_KIND}
          label="How it is worked out"
          name="kind"
          onChange={(event) => setKind(event.target.value)}
        />
        {kind === "FIXED" ? (
          <FigureField
            label="Employee pays (XCD)"
            name="employee_amount"
            required
          />
        ) : null}
        {kind === "SPLIT_PREMIUM" ? (
          <>
            <FigureField label="Premium (XCD)" name="premium" required />
            <FigureField
              label="Employee pays (% of the premium)"
              name="employee_share"
              required
            />
          </>
        ) : null}
        {kind.startsWith("PERCENT") ? <RateFields /> : null}
        <SourceFields />
      </PaySetupForm>
    </AddPanel>
  );
}

export function EnrolForm({
  deductions,
  orgSlug,
  people,
}: {
  /** `fixed`: somebody can have an amount of their own. */
  deductions: (Choice & { fixed: boolean })[];
  orgSlug: string;
  people: Choice[];
}) {
  const [chosen, setChosen] = useState("");
  const fixed = deductions.some((item) => item.fixed && item.value === chosen);
  return (
    <AddPanel title="Set up a deduction for somebody">
      <PaySetupForm
        action={enrolEmployeeAction}
        label="Save this person's deduction"
        onReset={() => setChosen("")}
        orgSlug={orgSlug}
      >
        <PaySelect
          choices={[CHOOSE, ...people]}
          label="Person"
          name="user_id"
          required
        />
        <PaySelect
          choices={[CHOOSE, ...deductions]}
          label="Deduction"
          name="deduction_type_id"
          onChange={(event) => setChosen(event.target.value)}
          required
        />
        {fixed ? (
          <FigureField
            label="Own amount (XCD, empty for the usual one)"
            name="amount"
          />
        ) : null}
        <DateFields hint="Give the last day if you know it: it cannot be added later." />
        <PayField
          label="Reference of the signed authorisation"
          maxLength={200}
          name="authorisation_reference"
          required
        />
        <p className="text-muted-foreground">
          Nothing is taken until the person confirms it under My deductions. You
          cannot set up your own.
        </p>
      </PaySetupForm>
    </AddPanel>
  );
}

const STATES: Choice[] = [
  { label: "Confirmed in writing", value: "CONFIRMED" },
  { label: "Confirmed by the owner", value: "OWNER_CONFIRMED" },
  { label: "Provisional again", value: "PROVISIONAL" },
];

export function TableStateForm({
  kind,
  name,
  orgSlug,
  state,
  tableId,
}: {
  kind: TableKind;
  name: string;
  orgSlug: string;
  state: string;
  tableId: string;
}) {
  return (
    <AddPanel
      title={
        state === "PROVISIONAL" ? "Confirm this table" : "Change its state"
      }
    >
      <PaySetupForm
        action={setTableStateAction}
        hidden={{ kind, state_now: state, table_id: tableId }}
        label={`Save the state of ${name}`}
        orgSlug={orgSlug}
      >
        <PaySelect
          choices={STATES.filter((choice) => choice.value !== state)}
          label="New state"
          name="rule_state"
        />
        <PayField
          label="Where it is confirmed, or why it is not"
          maxLength={200}
          name="note"
          required
        />
      </PaySetupForm>
    </AddPanel>
  );
}
