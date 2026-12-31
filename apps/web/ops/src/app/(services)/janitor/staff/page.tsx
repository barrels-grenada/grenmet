import type { Metadata } from "next";
import { NeedsAccess } from "@/components/access/needs-access";
import { JanitorHeader } from "@/components/janitorial/portal";
import { StaffManager } from "@/components/janitorial/staff-manager";
import { SecurityUrlProvider } from "@/components/users/security-url";
import {
  getJanitorialAccess,
  getJanitorialCatalogue,
  getJanitorialGrants,
  getJanitorialStaff,
} from "@/db/janitorial/queries";
import { getAuthAppUrl } from "@/lib/auth-config";

export const metadata: Metadata = {
  title: "Janitorial staff",
  description:
    "Cleaning contractor, contract cleaners and supervisor building access.",
};

export const dynamic = "force-dynamic";

export default async function JanitorStaffPage() {
  // Failures propagate to service-error.tsx, which reports them and offers retry.
  const access = await getJanitorialAccess();
  if (!access.canView) {
    return (
      <NeedsAccess
        ask="Ask a Janitorial administrator for a janitorial role. Field staff use the janitor app."
        module="Janitor"
      />
    );
  }
  const [people, grants, catalogue] = await Promise.all([
    getJanitorialStaff(),
    access.canManageScope ? getJanitorialGrants() : Promise.resolve(null),
    access.canManageScope ? getJanitorialCatalogue() : Promise.resolve(null),
  ]);

  // Older directories return everybody. Only the scoped response marks
  // roster eligibility, and shift planners can also see unassigned people.
  const shiftsOnly =
    !(access.canManageStaff || access.canManageShifts) &&
    access.buildingIds !== null &&
    access.buildingIds.length > 0 &&
    people.staff.length > 0 &&
    people.staff.every(
      (member) => "canRoster" in member && member.canRoster === false
    );

  return (
    <div className="space-y-6">
      <JanitorHeader
        crumbs={[{ href: "/janitor", label: "Janitorial" }]}
        title="Staff"
      >
        The cleaning contractor&apos;s people and which buildings GAA
        supervisors oversee.
      </JanitorHeader>
      <SecurityUrlProvider
        url={new URL("/security", getAuthAppUrl()).toString()}
      >
        <StaffManager
          buildings={catalogue?.buildings ?? []}
          canManageScope={access.canManageScope}
          canManageStaff={access.canManageStaff}
          contractors={people.contractors}
          grants={grants}
          hasBuilding={
            access.canManageStaff ||
            access.buildingIds === null ||
            access.buildingIds.length > 0
          }
          shiftsOnly={shiftsOnly}
          staff={people.staff}
        />
      </SecurityUrlProvider>
    </div>
  );
}
