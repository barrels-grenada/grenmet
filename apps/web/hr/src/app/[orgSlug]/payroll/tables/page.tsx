import type {
  DeductionTypePublic,
  EmployeeDeductionPublic,
  SocialInsuranceSchemePublic,
  TaxTablePublic,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PayStepUpForm, StepUpNotice } from "@/components/pay-step-up-form";
import {
  PayrollList,
  PayrollNav,
  PayrollReadProblem,
  PayrollSection,
  PortalNote,
  ROW_CLASS,
  RuleStateBadge,
} from "@/components/payroll-config";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadPayTables } from "@/lib/hr-payroll-config";
import { stepUpNotice } from "@/lib/hr-step-up";
import {
  codeLabel,
  formatMinorAmount,
  formatRecordDate,
} from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "Pay tables",
};

export const dynamic = "force-dynamic";

interface TablesProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const TRAILING_ZEROS = /\.?0+$/u;

function percent(rate: string): string {
  return `${(Number(rate) * 100).toFixed(2).replace(TRAILING_ZEROS, "")}%`;
}

interface Provenance {
  confirmed_at?: string | null;
  confirmed_by_name?: string | null;
  confirmed_by_user_id?: string | null;
  created_by_name?: string | null;
  created_by_user_id?: string | null;
}

function who(name?: string | null, userId?: string | null): string {
  if (name) {
    return name;
  }
  return userId ? "Name not available" : "Not recorded";
}

function provenance(row: Provenance): string {
  const created = `Created by ${who(row.created_by_name, row.created_by_user_id)}`;
  if (!row.confirmed_by_user_id) {
    return `${created}, not confirmed`;
  }
  const on = row.confirmed_at
    ? ` on ${formatRecordDate(row.confirmed_at.slice(0, 10))}`
    : "";
  return `${created}, confirmed by ${who(row.confirmed_by_name, row.confirmed_by_user_id)}${on}`;
}

function taxText(table: TaxTablePublic): string {
  const bands = [...(table.bands ?? [])]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((band) => percent(band.rate));
  return `Annual allowance ${formatMinorAmount(table.annual_allowance_minor, "XCD")}. Bands: ${bands.join(", ") || "none"}. From ${formatRecordDate(table.effective_from)}.`;
}

function schemeText(scheme: SocialInsuranceSchemePublic): string {
  return `Employee ${percent(scheme.employee_rate)}, employer ${percent(scheme.employer_rate)}. Ceilings ${formatMinorAmount(scheme.monthly_ceiling_minor, "XCD")} a month, ${formatMinorAmount(scheme.weekly_ceiling_minor, "XCD")} a week. From ${formatRecordDate(scheme.effective_from)}.`;
}

function typeText(type: DeductionTypePublic): string {
  const authorised = type.requires_authorisation
    ? "Needs the employee's authorisation first."
    : "No authorisation needed.";
  return `${codeLabel(type.kind)}. ${authorised} From ${formatRecordDate(type.effective_from)}.`;
}

/**
 * Pay tables at `/<orgSlug>/payroll/tables`, read only: income tax, social
 * insurance, deduction types and who is enrolled. FastAPI decides who may read
 * them. Creating and confirming tables stay in the staff portal.
 */
export default async function PayTablesPage({
  params,
  searchParams,
}: TablesProps) {
  const { orgSlug } = await params;
  const notice = stepUpNotice((await searchParams).step_up);
  const gate = await openMyScreen(orgSlug, "payroll/tables");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const { tables, enrolments, profiles } = await loadPayTables(
    accessToken,
    organisation.id
  );
  const people = new Map<string, string>(
    profiles.ok
      ? profiles.data.data.map((person) => [
          person.user_id,
          person.employee_name,
        ])
      : []
  );

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Pay tables"
      >
        <PayrollNav orgSlug={organisation.slug} />
        <p className="text-muted-foreground text-sm">
          Tables start as Provisional. Someone other than the creator confirms
          each one before its figures can be issued.
        </p>
      </MyScreenHeader>
      <StepUpNotice notice={notice} />
      {[tables, enrolments].some(
        (read) => !read.ok && read.reason === "step-up"
      ) ? (
        <PayStepUpForm
          notice={notice}
          orgSlug={organisation.slug}
          section="tables"
        />
      ) : null}
      {tables.ok ? (
        <>
          <Group
            describe={taxText}
            id="tax-heading"
            rows={tables.data.tax_tables}
            title="Income tax tables"
          />
          <Group
            describe={schemeText}
            id="insurance-heading"
            rows={tables.data.social_insurance}
            title="Social insurance"
          />
          <Group
            describe={typeText}
            id="types-heading"
            rows={tables.data.deduction_types}
            title="Deduction types"
          />
        </>
      ) : (
        <PayrollReadProblem reason={tables.reason} what="Pay tables" />
      )}
      <PayrollSection id="enrolments-heading" title="Employee deductions">
        {enrolments.ok ? (
          <Enrolments
            people={people}
            rows={enrolments.data.data}
            types={tables.ok ? tables.data.deduction_types : []}
          />
        ) : (
          <PayrollReadProblem
            reason={enrolments.reason}
            what="Employee deductions"
          />
        )}
      </PayrollSection>
      <PortalNote
        href={portalHref(env.GAA_ADMIN_APP_URL, "/hr/payroll/tables")}
      />
    </OrganisationPage>
  );
}

function Group<
  T extends Provenance & { id: string; name: string; rule_state: string },
>({
  describe,
  id,
  rows,
  title,
}: {
  describe: (row: T) => string;
  id: string;
  rows: T[];
  title: string;
}) {
  return (
    <PayrollSection id={id} title={title}>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">Nothing saved yet.</p>
      ) : (
        <PayrollList label={title}>
          {rows.map((row) => (
            <li className={ROW_CLASS} key={row.id}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{row.name}</span>
                <RuleStateBadge state={row.rule_state} />
              </div>
              <p>{describe(row)}</p>
              <p className="text-muted-foreground">{provenance(row)}</p>
            </li>
          ))}
        </PayrollList>
      )}
    </PayrollSection>
  );
}

function Enrolments({
  people,
  rows,
  types,
}: {
  people: Map<string, string>;
  rows: EmployeeDeductionPublic[];
  types: DeductionTypePublic[];
}) {
  if (rows.length === 0) {
    return (
      <p className="text-muted-foreground">
        No employees are enrolled in a deduction yet.
      </p>
    );
  }
  return (
    <PayrollList label="Employee deductions">
      {rows.map((row) => (
        <li className={ROW_CLASS} key={row.id}>
          <p className="font-medium">
            {people.get(row.user_id) ?? "Staff member"}
          </p>
          <p>
            {types.find((type) => type.id === row.deduction_type_id)?.name ??
              "Deduction"}
          </p>
          <p className="text-muted-foreground">
            {row.authorised_at
              ? `Authorised ${row.authorisation_reference ?? ""}`.trim()
              : "Not authorised yet"}
            .{" "}
            {row.employee_confirmed_at
              ? `Employee confirmed on ${formatRecordDate(row.employee_confirmed_at.slice(0, 10))}.`
              : "Waiting for the employee to confirm. Not deducted until they do."}
          </p>
        </li>
      ))}
    </PayrollList>
  );
}
