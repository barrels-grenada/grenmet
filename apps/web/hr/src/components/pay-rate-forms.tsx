"use client";

import { useState } from "react";
import {
  addItemRateAction,
  recordBasicPayAction,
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
import { TYPED_AFTER_DATED } from "@/lib/use-kept-form";

const REPLACES =
  "An earlier entry without a last day ends the day before this one starts.";

export function BasicPayForm({
  orgSlug,
  people,
}: {
  orgSlug: string;
  people: Choice[];
}) {
  const [basis, setBasis] = useState("SALARIED");
  const hourly = basis === "HOURLY";
  return (
    <AddPanel title="Set somebody's basic pay">
      <PaySetupForm
        action={recordBasicPayAction}
        label="Save basic pay"
        onReset={() => setBasis("SALARIED")}
        orgSlug={orgSlug}
        typed={TYPED_AFTER_DATED}
      >
        <PaySelect
          choices={[CHOOSE, ...people]}
          label="Person"
          name="user_id"
          required
        />
        <PaySelect
          choices={[
            { label: "Salary, an amount a month", value: "SALARIED" },
            { label: "By the hour", value: "HOURLY" },
          ]}
          label="Paid as"
          name="pay_basis"
          onChange={(event) => setBasis(event.target.value)}
        />
        <FigureField
          label={hourly ? "Hourly rate (XCD)" : "Basic pay a month (XCD)"}
          name="amount"
          required
        />
        <FigureField label="Standard hours a month" name="hours" required />
        <DateFields hint={REPLACES} />
        <PayField
          label="Reason for the change (optional)"
          maxLength={300}
          name="reason"
        />
        {hourly ? (
          <PayField
            label="Why not paid every two weeks (only on a longer pay calendar)"
            maxLength={300}
            name="calendar_override_reason"
          />
        ) : null}
        <p className="text-muted-foreground">You cannot set your own pay.</p>
      </PaySetupForm>
    </AddPanel>
  );
}

export function ItemRateForm({
  items,
  orgSlug,
}: {
  items: Choice[];
  orgSlug: string;
}) {
  const [kind, setKind] = useState("HOURLY_MULTIPLIER");
  return (
    <AddPanel title="Add an item rate">
      <PaySetupForm
        action={addItemRateAction}
        label="Save the rate"
        onReset={() => setKind("HOURLY_MULTIPLIER")}
        orgSlug={orgSlug}
      >
        <PaySelect
          choices={[CHOOSE, ...items]}
          label="Pay item"
          name="pay_item_id"
          required
        />
        <PaySelect
          choices={[
            { label: "Times the hourly rate", value: "HOURLY_MULTIPLIER" },
            { label: "A fixed amount", value: "FIXED_AMOUNT" },
          ]}
          label="How it is paid"
          name="rate_kind"
          onChange={(event) => setKind(event.target.value)}
        />
        {kind === "HOURLY_MULTIPLIER" ? (
          <FigureField
            label="How many times, for example 1.5"
            name="multiplier"
            required
          />
        ) : (
          <>
            <FigureField label="Fixed amount (XCD)" name="amount" required />
            <FigureField
              label="Guaranteed hours (optional)"
              name="guaranteed_hours"
            />
            <FigureField
              label="Times the hourly rate for those hours (optional)"
              name="guaranteed_multiplier"
            />
          </>
        )}
        <DateFields hint={REPLACES} />
        <PayField
          label="Where the rate comes from (optional)"
          maxLength={300}
          name="source_reference"
        />
      </PaySetupForm>
    </AddPanel>
  );
}
