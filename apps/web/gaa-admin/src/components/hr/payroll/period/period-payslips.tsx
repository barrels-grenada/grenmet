import "server-only";
import type { PayPeriodStatus } from "@barrelsgd/api-client";
import { hrListPeriodPayslips } from "@barrelsgd/api-client";
import { loadPayroll } from "../load-payroll";
import type { PayrollAccess } from "../payroll-access";
import { PayrollNoAccess } from "../payroll-states";
import { PeriodPayslipList } from "./payslip-list";
import { PeriodExports } from "./period-exports";
import { isLockedPeriod } from "./period-status";

/** The period's payslips and bank and GL files. Needs amount access and two-step verification. */
export async function PeriodPayslips({
  access,
  periodId,
  periodStart,
  securityUrl,
  status,
}: {
  access: PayrollAccess;
  periodId: string;
  periodStart: string;
  securityUrl: string;
  status: PayPeriodStatus;
}) {
  if (!access.canReadAmounts) {
    return <PayrollNoAccess what="Payslips for this period" />;
  }
  const payslips = await loadPayroll((client) =>
    hrListPeriodPayslips({ client, path: { period_id: periodId } }).unwrap()
  );
  const exportable = isLockedPeriod(status);
  return (
    <section aria-label="Payslips" className="space-y-6">
      <h2 className="text-lg font-semibold">Payslips</h2>
      <PeriodPayslipList payslips={payslips} securityUrl={securityUrl} />
      {access.canExport && exportable ? (
        <PeriodExports
          periodId={periodId}
          periodStart={periodStart}
          securityUrl={securityUrl}
        />
      ) : null}
    </section>
  );
}
