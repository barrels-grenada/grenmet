"use client";

import {
  Tabs,
  TabsContent,
  TabsTrigger,
} from "@barrelsgd/ui/components/ui/tabs";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabsList } from "@/components/layout/page-tabs";
import { OrganisationPanel } from "./organisation-panel";
import { PermissionSetsPanel } from "./permission-sets-panel";
import { WorkflowPanel } from "./workflow-panel";

interface GovernancePageProps {
  /** Link to the admin console roles screen; undefined off the deployed hosts. */
  accessReviewsHref?: string;
  rolesHref?: string;
  /** Whether this person may open the staff accounts page. */
  staffAccounts?: boolean;
}

/**
 * Roles, role assignments and access reviews moved to the admin console
 * (ADR-0070, #2274). What stays here has no console screen yet.
 */
export function GovernancePage({
  accessReviewsHref,
  rolesHref,
  staffAccounts = false,
}: GovernancePageProps) {
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        description="Organisation, workflow and permission-set settings."
        title="Organisation settings"
      />

      {staffAccounts ? (
        <p className="text-sm">
          <Link className="font-medium underline" href="/users">
            Staff accounts
          </Link>
          <span className="text-muted-foreground">
            {" "}
            to add people and manage their access.
          </span>
        </p>
      ) : null}

      <section
        aria-label="Roles have moved"
        className="bg-card rounded-xl border p-4 text-sm"
        role="status"
      >
        <p className="font-medium">Roles and access reviews have moved.</p>
        <p className="text-muted-foreground mt-1">
          Roles, people and access reviews are now managed in the Barrels admin
          console (administrators only).
        </p>
        {rolesHref && accessReviewsHref ? (
          <p className="mt-2 flex gap-4">
            <a className="underline" href={rolesHref}>
              Open roles
            </a>
            <a className="underline" href={accessReviewsHref}>
              Open access reviews
            </a>
          </p>
        ) : null}
      </section>

      <Tabs className="gap-4" defaultValue="organisation">
        <PageTabsList>
          <TabsTrigger value="organisation">Organisation</TabsTrigger>
          <TabsTrigger value="workflows">Workflows</TabsTrigger>
          <TabsTrigger value="permission-sets">Permission sets</TabsTrigger>
        </PageTabsList>
        <TabsContent value="organisation">
          <OrganisationPanel />
        </TabsContent>
        <TabsContent value="workflows">
          <WorkflowPanel />
        </TabsContent>
        <TabsContent value="permission-sets">
          <PermissionSetsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
