import type {
  DepartmentPublic,
  ParkingPermitListPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import { DoneMessage } from "@/components/done-message";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { DecalForm } from "@/components/parking-forms";
import { ParkingItem } from "@/components/parking-item";
import { SELECT_CLASS } from "@/components/setup-field";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import type { HrLoad } from "@/lib/hr-load";
import { loadDepartmentParking, PARKING_PAGE_SIZE } from "@/lib/hr-parking";
import { loadRosterDepartments } from "@/lib/hr-roster";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";
import { grenadaToday } from "@/lib/parking-expiry";
import { PARKING_ISSUE_KEY, waitsForDecal } from "@/lib/parking-shared";

export const metadata: Metadata = { title: "Parking permits" };

export const dynamic = "force-dynamic";

interface ParkingProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{
    department?: QueryValue;
    done?: QueryValue;
    page?: QueryValue;
  }>;
}

/**
 * The parking applications of one department at `/<orgSlug>/parking`, with a form to
 * record the decal of an approved one. The API decides who may see a department and
 * who may give out a decal; the key only decides whether the form is shown.
 */
export default async function ParkingPage({
  params,
  searchParams,
}: ParkingProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "parking");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const query = await searchParams;
  const page = pickPage(query.page);
  const departments = await loadRosterDepartments(accessToken, organisation.id);
  const choices = departments.ok ? departments.value : [];
  const wanted = first(query.department);
  const department = choices.find((item) => item.id === wanted) ?? choices[0];
  let body = (
    <p className="text-muted-foreground" role="alert">
      {!departments.ok && departments.reason === "unavailable"
        ? "We could not load the departments just now. Refresh the page to try again."
        : "You cannot see parking applications in this organisation."}
    </p>
  );
  if (department) {
    const [load, people, access] = await Promise.all([
      loadDepartmentParking(accessToken, department.id, page),
      loadCoApproverChoices(accessToken, department.id, ""),
      loadMyPermissionKeys(accessToken),
    ]);
    body = (
      <>
        <DepartmentChoice current={department} departments={choices} />
        <Applications
          department={department}
          load={load}
          mayIssue={
            access.ok &&
            (access.superuser === true || access.keys.has(PARKING_ISSUE_KEY))
          }
          orgSlug={organisation.slug}
          page={page}
          people={
            people.ok
              ? new Map(people.choices.map((item) => [item.userId, item.name]))
              : null
          }
        />
      </>
    );
  }
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Parking permits"
      />
      {first(query.done) === "issued" ? (
        <DoneMessage>Decal recorded.</DoneMessage>
      ) : null}
      {body}
    </OrganisationPage>
  );
}

function DepartmentChoice({
  current,
  departments,
}: {
  current: DepartmentPublic;
  departments: DepartmentPublic[];
}) {
  if (departments.length === 1) {
    return null;
  }
  return (
    <form className="flex flex-wrap items-end gap-3 text-sm" method="get">
      <label className="min-w-0 space-y-1" htmlFor="parking-department">
        <span>Department</span>
        <select
          className={SELECT_CLASS}
          defaultValue={current.id}
          id="parking-department"
          key={current.id}
          name="department"
        >
          {departments.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <Button className="min-h-11" type="submit" variant="outline">
        Show
      </Button>
    </form>
  );
}

function Applications({
  department,
  load,
  mayIssue,
  orgSlug,
  page,
  people,
}: {
  department: DepartmentPublic;
  load: HrLoad<ParkingPermitListPublic>;
  mayIssue: boolean;
  orgSlug: string;
  page: number;
  /** Names in the department; null when they could not be read. */
  people: ReadonlyMap<string, string> | null;
}) {
  if (!load.ok) {
    return (
      <p className="text-muted-foreground" role="alert">
        {load.reason === "unavailable"
          ? "We could not load the applications just now. Refresh the page to try again."
          : "You cannot see the parking applications of this department."}
      </p>
    );
  }
  const today = grenadaToday();
  const { count, data } = load.value;
  return (
    <section aria-labelledby="applications-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="applications-heading">
        {department.name}
      </h2>
      {count === 0 ? (
        <p className="text-muted-foreground">No parking applications yet.</p>
      ) : null}
      {data.length > 0 ? (
        <ul
          aria-label="Parking applications"
          className="divide-border divide-y rounded-lg border"
        >
          {data.map((permit) => (
            <ParkingItem
              key={permit.id}
              orgSlug={orgSlug}
              permit={permit}
              person={
                people?.get(permit.user_id) ??
                (people ? "no longer in this department" : "name not loaded")
              }
              today={today}
            >
              {mayIssue && waitsForDecal(permit) ? (
                <DecalForm
                  departmentId={department.id}
                  orgSlug={orgSlug}
                  page={page}
                  permitId={permit.id}
                  registration={permit.vehicle_registration_no}
                  today={today}
                />
              ) : null}
            </ParkingItem>
          ))}
        </ul>
      ) : null}
      <PageLinks
        hrefFor={(next) =>
          hrefWith(`/${orgSlug}/parking`, {
            department: department.id,
            page: String(next),
          })
        }
        label="Parking pages"
        page={page}
        pages={Math.ceil(count / PARKING_PAGE_SIZE)}
      />
    </section>
  );
}
