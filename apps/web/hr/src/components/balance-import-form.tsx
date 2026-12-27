"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import { importBalancesAction } from "@/app/[orgSlug]/setup/balance-import/actions";
import { AccountForm } from "@/components/account-form";
import type { BalanceImportState } from "@/lib/balance-import-state";
import { BALANCE_IMPORT_IDLE } from "@/lib/balance-import-state";

/**
 * Opening leave balances from a spreadsheet export. A plain form with a server
 * action, so it works with scripts off: "Check file" posts nothing, and
 * "Post balances" posts only when every row is valid.
 */
export function BalanceImportForm({ orgSlug }: { orgSlug: string }) {
  const id = useId();
  const [state, action, pending] = useActionState<BalanceImportState, FormData>(
    importBalancesAction.bind(null, orgSlug),
    BALANCE_IMPORT_IDLE
  );
  const result = state.result;
  return (
    <div className="space-y-6">
      <AccountForm
        action={action}
        className="grid max-w-md gap-3"
        state={state}
      >
        <label htmlFor={`${id}-source`}>
          Source of the figures
          <Input
            id={`${id}-source`}
            maxLength={100}
            minLength={3}
            name="source"
            required
          />
          <span className="text-muted-foreground block text-sm">
            For example, the name and date of the report these came from.
          </span>
        </label>
        <label htmlFor={`${id}-as-of`}>
          Balances as of
          <Input id={`${id}-as-of`} name="asOf" required type="date" />
        </label>
        <label htmlFor={`${id}-file`}>
          CSV file
          <Input
            accept=".csv,text/csv"
            id={`${id}-file`}
            name="file"
            type="file"
          />
        </label>
        <label htmlFor={`${id}-csv`}>
          Or paste the rows
          <textarea
            className="border-input bg-background block min-h-32 w-full rounded-md border px-3 py-2"
            id={`${id}-csv`}
            name="csv"
            rows={6}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={pending}
            name="intent"
            type="submit"
            value="check"
            variant="outline"
          >
            Check file
          </Button>
          <Button disabled={pending} name="intent" type="submit" value="apply">
            Post balances
          </Button>
        </div>
      </AccountForm>
      {state.message ? (
        <p role={state.status === "error" ? "alert" : "status"}>
          {state.message}
        </p>
      ) : null}
      {result && result.rows.length > 0 ? (
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Rows in the balance file</caption>
          <thead>
            <tr>
              <th scope="col">Row</th>
              <th scope="col">Employee</th>
              <th scope="col">Leave type</th>
              <th scope="col">Balance</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row) => (
              <tr key={row.row}>
                <td>{row.row}</td>
                <td>{row.employee_number}</td>
                <td>{row.leave_type}</td>
                <td>{row.balance ?? ""}</td>
                <td>{row.message ?? "OK"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
