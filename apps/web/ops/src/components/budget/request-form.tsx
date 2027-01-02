import { randomUUID } from "node:crypto";
import type { BudgetRequestPublic } from "@barrelsgd/api-client";
import { BUTTON, FIELD } from "@/components/controls";
import { CARD } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { Choice, Text } from "@/components/tenancies/fields";
import { typedAmount } from "@/lib/budget/words";

const CURRENCIES = ["XCD", "USD", "EUR", "GBP"];

function Long({
  label,
  most,
  name,
  value,
}: Readonly<{
  label: string;
  most: number;
  name: string;
  value?: string | null;
}>) {
  return (
    <label className="block">
      {label} (optional)
      <textarea
        className={FIELD}
        defaultValue={value ?? ""}
        maxLength={most}
        name={name}
        rows={4}
      />
    </label>
  );
}

/** A new request, or the draft as it is now. Amounts are never filled in. */
export function RequestForm({
  action,
  department,
  draft,
  lines,
  year,
}: Readonly<{
  action: string;
  department: string;
  draft: BudgetRequestPublic | null;
  /** Budget lines of this person's earlier requests. */
  lines: string[];
  /** The year it is now in Grenada. */
  year: string;
}>) {
  return (
    <KeptForm
      action={action}
      className="max-w-xl"
      comesBack
      once={draft ? undefined : randomUUID()}
    >
      {draft ? (
        <>
          <input name="revision" type="hidden" value={draft.revision} />
          <input name="round" type="hidden" value={draft.round} />
        </>
      ) : null}
      <p className="break-words">
        Department: {draft?.department_name ?? department}. From your employment
        record.
      </p>
      <Text
        label="What you ask for"
        most={200}
        name="item"
        value={draft?.item}
      />
      <Long label="Details" most={1000} name="details" value={draft?.details} />
      <Text
        draftStart={!draft}
        hint={draft ? undefined : "This year. Change it for another budget."}
        label="Year of the budget"
        name="budget_year"
        type="number"
        value={draft ? String(draft.budget_year) : year}
      />
      <Text
        label="Budget line"
        most={100}
        name="budget_line"
        optional
        options={lines}
        value={draft?.budget_line ?? ""}
      />
      <Choice
        hint={draft ? undefined : "The currency used in Grenada."}
        label="Currency"
        name="currency"
        options={CURRENCIES.map((one) => [one, one])}
        value={draft?.currency ?? "XCD"}
      />
      <Choice
        label="Does the budget have this item?"
        name="basis"
        options={[
          ["budgeted", "Yes, the budget has it"],
          ["substitute", "No, it takes the place of another item"],
        ]}
        value={draft?.basis}
      />
      <fieldset className={CARD}>
        <legend className="font-semibold">
          Only when it takes the place of another item
        </legend>
        <Text
          label="The item in the budget"
          most={200}
          name="replaces_item"
          required={false}
          value={draft?.replaces_item ?? ""}
        />
        <Long
          label="Why this one instead"
          most={500}
          name="substitute_reason"
          value={draft?.substitute_reason}
        />
      </fieldset>
      <Text
        hint="For this item, or for the item it takes the place of. For example 1200.50. Write 0 if the budget has nothing."
        label="Amount in the budget"
        most={15}
        name="budgeted"
        value={draft ? typedAmount(draft.budgeted_amount_minor) : ""}
      />
      <Text
        hint="For example 1200.50"
        label="Amount you ask for"
        most={15}
        name="requested"
        value={draft ? typedAmount(draft.requested_amount_minor) : ""}
      />
      <button className={BUTTON} type="submit">
        Save the draft
      </button>
      <p>Nobody else sees a draft. You send it on the next page.</p>
    </KeptForm>
  );
}
