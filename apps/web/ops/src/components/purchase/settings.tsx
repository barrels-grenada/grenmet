import { budgetCurrencySchema } from "@barrelsgd/api-client";
import { BUTTON, FIELD } from "@/components/controls";
import { PolicyEditor } from "./policy-editor";
import type { PageProps } from "./shared";
import { PurchaseFrame } from "./shared";

export async function PurchaseSettingsPage({
  params,
  searchParams,
}: PageProps) {
  const [{ org }, asked] = await Promise.all([params, searchParams]);
  const path = `/${encodeURIComponent(org)}/purchase-orders/settings`;
  const selected = budgetCurrencySchema.safeParse(asked.currency ?? "XCD");
  const currency = selected.success ? selected.data : "XCD";
  return (
    <PurchaseFrame
      org={org}
      path={`${path}?currency=${currency}`}
      read={async (api) => {
        const [policy, people] = await Promise.all([
          api.levels(currency),
          api.signers(),
        ]);
        return { policy, people };
      }}
      title="Approval levels"
    >
      {({ policy, people }) => (
        <>
          <p>Changes apply only to later submissions.</p>
          <form
            action={path}
            autoComplete="off"
            className="flex flex-wrap items-end gap-2"
          >
            <label>
              Currency
              <select className={FIELD} defaultValue={currency} name="currency">
                {budgetCurrencySchema.options.map((code) => (
                  <option key={code}>{code}</option>
                ))}
              </select>
            </label>
            <button className={BUTTON} type="submit">
              Show levels
            </button>
          </form>
          {policy ? (
            <p>Current levels for {currency}</p>
          ) : (
            <p>No approval levels set for {currency}.</p>
          )}
          <PolicyEditor
            currency={currency}
            key={currency}
            path={path}
            people={people}
            policy={policy}
          />
        </>
      )}
    </PurchaseFrame>
  );
}
