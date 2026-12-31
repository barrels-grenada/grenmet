import type {
  DeductionTypePublic,
  EmployeeDeductionPublic,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PayStepUpForm } from "@/components/pay-step-up-form";
import {
  DeductionTypeForm,
  EnrolForm,
  SchemeForm,
  TableStateForm,
  TaxTableForm,
} from "@/components/pay-table-forms";
import {
  PayrollList,
  PayrollNav,
  PayrollReadProblem,
  PayrollSection,
  ROW_CLASS,
  RuleStateBadge,
} from "@/components/payroll-config";
import { loadMyPermissionKeys, mayDoForOthers } from "@/lib/hr-access";
import { loadPayTables } from "@/lib/hr-payroll-config";
import { stepUpNotice } from "@/lib/hr-step-up";
import { formatRecordDate } from "@/lib/my-record-format";
import { personChoice } from "@/lib/pay-people";
import type { TableKind } from "@/lib/pay-table-words";
import {
  datesWords,
  deductionWords,
  enrolmentWords,
  schemeWords,
  takesOwnAmount,
  taxWords,
} from "@/lib/pay-table-words";

export const metadata: Metadata = {
  title: "Pay tables",
};

export const dynamic = "force-dynamic";

interface TablesProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

interface Provenance {
  confirmation_note?: string | null;
  confirmed_at?: string | null;
  confirmed_by_name?: string | null;
  confirmed_by_user_id?: string | null;
  created_by_name?: string | null;
  created_by_user_id?: string | null;
  source_note?: string | null;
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

/**
 * Pay tables at `/<orgSlug>/payroll/tables`: income tax, social insurance,
 * deduction types and whose pay they are taken from, with the forms that add one and
 * confirm a table. FastAPI decides who may read, add and confirm them.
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
  const [{ tables, enrolments, profiles }, access] = await Promise.all([
    loadPayTables(accessToken, organisation.id),
    loadMyPermissionKeys(accessToken),
  ]);
  const canManage = mayDoForOthers(access, "hr.payroll.rates.manage");
  const confirmer = mayDoForOthers(access, "hr.payroll.tables.confirm")
    ? { orgSlug: organisation.slug, userId: gate.account }
    : null;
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
            confirmer={confirmer}
            describe={taxWords}
            id="tax-heading"
            kind="tax"
            rows={tables.data.tax_tables}
            title="Income tax tables"
          >
            {canManage ? <TaxTableForm orgSlug={organisation.slug} /> : null}
          </Group>
          <Group
            confirmer={confirmer}
            describe={schemeWords}
            id="insurance-heading"
            kind="social-insurance"
            rows={tables.data.social_insurance}
            title="Social insurance"
          >
            {canManage ? <SchemeForm orgSlug={organisation.slug} /> : null}
          </Group>
          <Group
            confirmer={confirmer}
            describe={deductionWords}
            id="types-heading"
            kind="deduction"
            rows={tables.data.deduction_types}
            title="Deduction types"
          >
            {canManage ? (
              <DeductionTypeForm orgSlug={organisation.slug} />
            ) : null}
          </Group>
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
        {canManage && tables.ok && enrolments.ok && profiles.ok ? (
          <EnrolForm
            deductions={tables.data.deduction_types
              .filter((type) => type.is_active)
              .map((type) => ({
                fixed: takesOwnAmount(type.kind),
                label: `${type.name}, ${datesWords(type.effective_from, type.effective_to)}`,
                value: type.id,
              }))}
            orgSlug={organisation.slug}
            people={profiles.data.data.map(personChoice)}
          />
        ) : null}
      </PayrollSection>
    </OrganisationPage>
  );
}

function Group<
  T extends Provenance & { id: string; name: string; rule_state: string },
>({
  children,
  confirmer,
  describe,
  id,
  kind,
  rows,
  title,
}: {
  children: ReactNode;
  /** Who may confirm a table here, or null. */
  confirmer: { orgSlug: string; userId: string } | null;
  describe: (row: T) => string;
  id: string;
  kind: TableKind;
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
              {row.source_note ? <p>Source: {row.source_note}</p> : null}
              <p className="text-muted-foreground">{provenance(row)}</p>
              {row.confirmation_note ? (
                <p className="text-muted-foreground">
                  Note: {row.confirmation_note}
                </p>
              ) : null}
              {confirmer ? (
                <Confirm confirmer={confirmer} kind={kind} row={row} />
              ) : null}
            </li>
          ))}
        </PayrollList>
      )}
      {children}
    </PayrollSection>
  );
}

/** The API refuses whoever made the table, so that person is told and not asked. */
function Confirm({
  confirmer,
  kind,
  row,
}: {
  confirmer: { orgSlug: string; userId: string };
  kind: TableKind;
  row: Provenance & { id: string; name: string; rule_state: string };
}) {
  return row.created_by_user_id === confirmer.userId ? (
    <p className="text-muted-foreground">
      You made this table, so somebody else confirms it.
    </p>
  ) : (
    <TableStateForm
      kind={kind}
      name={row.name}
      orgSlug={confirmer.orgSlug}
      state={row.rule_state}
      tableId={row.id}
    />
  );
}

function EnrolmentLine({
  row,
  type,
}: {
  row: EmployeeDeductionPublic;
  type?: DeductionTypePublic;
}) {
  return (
    <p>
      {type?.name ?? "Deduction"}. {enrolmentWords(row, type?.kind)}
    </p>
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
          <EnrolmentLine
            row={row}
            type={types.find((type) => type.id === row.deduction_type_id)}
          />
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
