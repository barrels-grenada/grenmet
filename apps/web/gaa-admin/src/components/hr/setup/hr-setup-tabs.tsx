"use client";

import {
  useAuthGetEffectiveAccess,
  useHrGetOrganisations,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import {
  Tabs,
  TabsContent,
  TabsTrigger,
} from "@barrelsgd/ui/components/ui/tabs";
import { useEffect, useState } from "react";
import { PageTabsList } from "@/components/layout/page-tabs";
import { reportError } from "@/lib/report-error";
import { BalanceImport } from "./balance-import";
import { DepartmentsManager } from "./departments-manager";
import { HolidaysManager } from "./holidays-manager";
import { JobRolesSetup } from "./job-roles-setup";
import { useJobRolesOn } from "./job-roles-switch";
import { NotificationSettings } from "./notification-settings";
import { OrganisationIdentity } from "./organisation-identity";
import { RosterRulesManager } from "./roster-rules-manager";
import { ShiftTypesManager } from "./shift-types-manager";
import { StaffSetupManager } from "./staff-setup";

export function HrSetupTabs() {
  const actor = useSessionUser();
  const jobRoles = useJobRolesOn();
  const accessQuery = useAuthGetEffectiveAccess({
    query: { enabled: !actor.is_superuser },
  });
  const allScopeKeys = accessQuery.data?.all_scope_permission_keys ?? [];
  const globalKeys = accessQuery.data?.global_permission_keys ?? [];
  // Shift types and holidays are shared by every organisation: only a key held
  // without a scope changes them, and each list has its own.
  const canChangeShared = (key: string) =>
    actor.is_superuser || globalKeys.includes(key);
  const scopedKeys = accessQuery.data?.permission_keys ?? [];
  const canEditOrganisationRules =
    actor.is_superuser || allScopeKeys.includes("roster.rules.manage");
  const canEditDepartmentRules =
    actor.is_superuser || scopedKeys.includes("roster.rules.manage");
  const canManageNotifications =
    actor.is_superuser || allScopeKeys.includes("notifications.manage");
  const organisationsQuery = useHrGetOrganisations();
  const organisations = organisationsQuery.data ?? [];
  const [selected, setSelected] = useState("");
  useEffect(() => {
    if (accessQuery.error) reportError(accessQuery.error, "hr-setup-access");
  }, [accessQuery.error]);
  useEffect(() => {
    if (organisationsQuery.error)
      reportError(organisationsQuery.error, "hr-setup-organisations");
  }, [organisationsQuery.error]);
  const organisationId =
    selected || (organisations.length === 1 ? organisations[0]?.id : "");
  const validOrganisation = organisations.some(
    (organisation) => organisation.id === organisationId
  );
  if (organisationsQuery.isPending)
    return <p role="status">Loading organisations…</p>;
  if (organisationsQuery.isError)
    return <p role="alert">Unable to load organisations. Refresh to retry.</p>;
  return (
    <div className="space-y-4">
      <OrganisationIdentity
        onChange={setSelected}
        organisations={organisations}
        value={organisationId ?? ""}
      />
      {validOrganisation ? (
        <Tabs
          className="w-full flex-col gap-4"
          defaultValue={actor.is_superuser ? "staff" : "departments"}
          key={organisationId}
        >
          <PageTabsList>
            {actor.is_superuser && (
              <TabsTrigger value="staff">Staff baseline</TabsTrigger>
            )}
            {jobRoles && <TabsTrigger value="job-roles">Job roles</TabsTrigger>}
            <TabsTrigger value="shifts">Shift types</TabsTrigger>
            <TabsTrigger value="holidays">Holidays</TabsTrigger>
            <TabsTrigger value="departments">Departments</TabsTrigger>
            <TabsTrigger value="rules">Roster rules</TabsTrigger>
            {canManageNotifications && (
              <TabsTrigger value="notifications">Notifications</TabsTrigger>
            )}
          </PageTabsList>
          {actor.is_superuser && (
            <TabsContent className="w-full min-w-0" value="staff">
              <StaffSetupManager organisationId={organisationId} />
              <div className="mt-8 border-t pt-6">
                <BalanceImport organisationId={organisationId ?? ""} />
              </div>
            </TabsContent>
          )}
          {jobRoles && (
            <TabsContent className="w-full min-w-0" value="job-roles">
              <JobRolesSetup organisationId={organisationId ?? ""} />
            </TabsContent>
          )}
          <TabsContent className="w-full min-w-0" value="shifts">
            <p className="mb-3 text-sm">
              Shared shift definitions. Department rosters determine where each
              shift is used.
            </p>
            <ShiftTypesManager
              canManage={canChangeShared("roster.shift_types.manage")}
            />
          </TabsContent>
          <TabsContent className="w-full min-w-0" value="holidays">
            <HolidaysManager
              canManage={canChangeShared("roster.holidays.manage")}
              canRemove={canChangeShared("roster.holidays.remove")}
            />
          </TabsContent>
          <TabsContent className="w-full min-w-0" value="departments">
            <DepartmentsManager organisationId={organisationId} />
          </TabsContent>
          <TabsContent className="w-full min-w-0" value="rules">
            <RosterRulesManager
              canEditDepartment={canEditDepartmentRules}
              canEditOrganisation={canEditOrganisationRules}
              organisationId={organisationId}
            />
          </TabsContent>
          {canManageNotifications && (
            <TabsContent className="w-full min-w-0" value="notifications">
              <NotificationSettings organisationId={organisationId} />
            </TabsContent>
          )}
        </Tabs>
      ) : (
        <p>Select an organisation to open HR setup.</p>
      )}
    </div>
  );
}
