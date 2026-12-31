import type {
  EmployeePayProfilePublic,
  PayrollDepartmentSettingPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import {
  DepartmentDefaultForm,
  PayProfileForm,
} from "@/components/pay-profile-forms";
import type { Choice } from "@/components/pay-setup-fields";
import { AddPanel } from "@/components/pay-setup-fields";
import {
  PayrollList,
  PayrollNav,
  PayrollReadProblem,
  PayrollSection,
  ROW_CLASS,
} from "@/components/payroll-config";
import { loadMyPermissionKeys, mayDoForOthers } from "@/lib/hr-access";
import { loadPayProfiles } from "@/lib/hr-payroll-setup";
import { loadPayCalendars, loadPayDepartments } from "@/lib/hr-payroll-work";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";

export const metadata: Metadata = {
  title: "People in payroll",
};

export const dynamic = "force-dynamic";

const PEOPLE_PER_PAGE = 25;
const SEARCH_MAX = 100;

interface PeopleProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ page?: QueryValue; q?: QueryValue }>;
}

/** Everybody whose name, number or payroll reference has these words in it. */
function matching(people: EmployeePayProfilePublic[], search: string) {
  const words = search.toLowerCase();
  return people.filter((person) =>
    [person.employee_name, person.employee_number, person.payroll_reference]
      .join(" ")
      .toLowerCase()
      .includes(words)
  );
}

/**
 * Pay profiles at `/<orgSlug>/payroll/people`: which calendar somebody is paid on, whether
 * they count as a shift worker and their number in payroll. No amounts. FastAPI decides who
 * may read them; only organisation-wide preparers change them, and never their own.
 */
export default async function PayPeoplePage({
  params,
  searchParams,
}: PeopleProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "payroll/people");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const query = await searchParams;
  const search = (first(query.q) ?? "").trim().slice(0, SEARCH_MAX);
  const page = pickPage(query.page);
  const [profiles, departments, calendars, access] = await Promise.all([
    loadPayProfiles(accessToken, organisation.id),
    loadPayDepartments(accessToken, organisation.id),
    loadPayCalendars(accessToken, organisation.id),
    loadMyPermissionKeys(accessToken),
  ]);
  const canPrepare = mayDoForOthers(access, "hr.payroll.prepare");
  const found = profiles.ok ? matching(profiles.data.people, search) : [];
  const path = `/${organisation.slug}/payroll/people`;

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="People in payroll"
      >
        <PayrollNav orgSlug={organisation.slug} />
      </MyScreenHeader>
      <PayrollSection id="people-heading" title="People">
        {profiles.ok ? (
          <>
            <form
              className="flex max-w-md flex-wrap items-end gap-3 text-sm"
              method="get"
            >
              <label className="flex-1 space-y-1" htmlFor="people-search">
                <span>Name or number</span>
                <Input
                  className="min-h-11"
                  defaultValue={search}
                  id="people-search"
                  key={search}
                  maxLength={SEARCH_MAX}
                  name="q"
                  type="search"
                />
              </label>
              <Button className="min-h-11" type="submit" variant="outline">
                Search
              </Button>
            </form>
            <People
              calendars={
                calendars.ok
                  ? calendars.data.data.map((calendar) => ({
                      label: calendar.name,
                      value: calendar.id,
                    }))
                  : null
              }
              canPrepare={canPrepare}
              departments={departments.ok ? departments.data.data : []}
              me={gate.account}
              orgSlug={organisation.slug}
              reasonVisible={profiles.data.reasonVisible}
              rows={found.slice(
                (page - 1) * PEOPLE_PER_PAGE,
                page * PEOPLE_PER_PAGE
              )}
            />
            <PageLinks
              hrefFor={(to) =>
                hrefWith(path, {
                  page: to === 1 ? undefined : String(to),
                  q: search,
                })
              }
              label="Pages of people"
              page={page}
              pages={Math.ceil(found.length / PEOPLE_PER_PAGE)}
            />
          </>
        ) : (
          <PayrollReadProblem reason={profiles.reason} what="Pay profiles" />
        )}
      </PayrollSection>
      <PayrollSection id="departments-heading" title="Shift work by department">
        <p className="text-muted-foreground text-sm">
          Shift workers get a meal allowance more than 2 hours after their
          8-hour shift, others when they leave after 18:30. These rules are
          provisional.
        </p>
        {departments.ok ? (
          <Departments
            canPrepare={canPrepare}
            orgSlug={organisation.slug}
            rows={departments.data.data}
          />
        ) : (
          <PayrollReadProblem
            reason={departments.reason}
            what="The departments"
          />
        )}
      </PayrollSection>
    </OrganisationPage>
  );
}

function shiftWords(shifts: boolean): string {
  return shifts ? "Shift workers" : "Not shift workers";
}

function Departments({
  canPrepare,
  orgSlug,
  rows,
}: {
  canPrepare: boolean;
  orgSlug: string;
  rows: PayrollDepartmentSettingPublic[];
}) {
  if (rows.length === 0) {
    return (
      <p className="text-muted-foreground">No departments you may read.</p>
    );
  }
  return (
    <PayrollList label="Shift work by department">
      {rows.map((row) => (
        <li className={ROW_CLASS} key={row.department_id}>
          <p className="font-medium">{row.department_name}</p>
          <p>{shiftWords(row.shift_worker_default)}</p>
          {canPrepare ? (
            <AddPanel title="Change it">
              <DepartmentDefaultForm department={row} orgSlug={orgSlug} />
            </AddPanel>
          ) : null}
        </li>
      ))}
    </PayrollList>
  );
}

function People({
  calendars,
  canPrepare,
  departments,
  me,
  orgSlug,
  reasonVisible,
  rows,
}: {
  /** Null when they could not be read: then nothing about a person can be saved. */
  calendars: Choice[] | null;
  canPrepare: boolean;
  departments: PayrollDepartmentSettingPublic[];
  me: string;
  orgSlug: string;
  reasonVisible: boolean;
  rows: EmployeePayProfilePublic[];
}) {
  if (rows.length === 0) {
    return <p className="text-muted-foreground">Nobody found.</p>;
  }
  return (
    <>
      {canPrepare && calendars === null ? (
        <PayrollReadProblem reason="unavailable" what="The pay calendars" />
      ) : null}
      <PayrollList label="People">
        {rows.map((person) => (
          <li className={ROW_CLASS} key={person.user_id}>
            <p className="font-medium">
              {person.employee_name}
              {person.employee_number ? ` (${person.employee_number})` : ""}
            </p>
            <p>
              {[
                calendars?.find((item) => item.value === person.calendar_id)
                  ?.label ??
                  (person.calendar_id
                    ? "Own pay calendar"
                    : "Usual pay calendar"),
                person.effective_shift_worker
                  ? "shift worker"
                  : "not a shift worker",
                person.payroll_reference
                  ? `payroll reference ${person.payroll_reference}`
                  : "no payroll reference",
              ].join(", ")}
            </p>
            {canPrepare && calendars && person.user_id !== me ? (
              <AddPanel title="Change it">
                <PayProfileForm
                  calendars={calendars}
                  departmentShifts={
                    departments.find(
                      (row) => row.department_id === person.department_id
                    )?.shift_worker_default
                  }
                  orgSlug={orgSlug}
                  profile={person}
                  reasonVisible={reasonVisible}
                />
              </AddPanel>
            ) : null}
            {canPrepare && person.user_id === me ? (
              <p className="text-muted-foreground">
                Somebody else changes your own.
              </p>
            ) : null}
          </li>
        ))}
      </PayrollList>
    </>
  );
}
