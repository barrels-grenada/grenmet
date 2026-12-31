"use client";

import { saveExportSettingsAction } from "@/app/[orgSlug]/payroll/setup-actions";
import { PayField, PaySetupForm } from "@/components/pay-setup-fields";
import { BANK_COLUMN, GL_ACCOUNT } from "@/lib/pay-export-words";

export function ExportSettingsForm({
  accounts,
  available,
  columns,
  orgSlug,
}: {
  accounts: Record<string, string>;
  available: string[];
  columns: string[];
  orgSlug: string;
}) {
  // The boxes are sent from the top down, so the saved columns come first, in their order.
  const saved = columns.filter((key) => available.includes(key));
  const rest = available.filter((key) => !saved.includes(key));
  return (
    <PaySetupForm
      action={saveExportSettingsAction}
      keep
      label="Save the export settings"
      orgSlug={orgSlug}
    >
      <fieldset>
        <legend className="font-medium">
          Bank file columns, in this order
        </legend>
        {[...saved, ...rest].map((key) => (
          <label className="flex min-h-11 items-center gap-2" key={key}>
            <input
              defaultChecked={columns.includes(key)}
              name="bank_columns"
              type="checkbox"
              value={key}
            />
            {BANK_COLUMN[key] ?? key}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-4">
        <legend className="mb-2 font-medium">Account codes</legend>
        <p className="text-muted-foreground">
          Leave a code empty while there is none: the journal then reads
          UNMAPPED.
        </p>
        {Object.entries(GL_ACCOUNT).map(([key, label]) => (
          <PayField
            defaultValue={accounts[key] ?? ""}
            key={key}
            label={label}
            maxLength={60}
            name={key}
          />
        ))}
      </fieldset>
    </PaySetupForm>
  );
}
