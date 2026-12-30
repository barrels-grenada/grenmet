"use client";

import { useSessionUser } from "@barrelsgd/auth";
import type { ReactNode } from "react";
import { createContext, use } from "react";

const JobRolesContext = createContext(false);

/**
 * Offers the roles of a job on the screens below: the `job-roles` release switch is on
 * (read by the server page) and the reader is a superuser, who alone may use it (ADR-0055).
 */
export function JobRolesSwitch({
  children,
  on,
}: {
  children: ReactNode;
  on: boolean;
}) {
  const user = useSessionUser();
  return (
    <JobRolesContext value={on && Boolean(user.is_superuser)}>
      {children}
    </JobRolesContext>
  );
}

export function useJobRolesOn(): boolean {
  return use(JobRolesContext);
}
