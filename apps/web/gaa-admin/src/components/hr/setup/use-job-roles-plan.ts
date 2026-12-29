"use client";

import type { ResponseError } from "@barrelsgd/api-client";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { reportError } from "@/lib/report-error";
import type { ReviewedPlan } from "./setup-api";
import { JOB_ROLES_KEY, readJobRolesPlan } from "./setup-api";

/** What a job suggests; for a person, compared with what they have now. */
export function useJobRolesPlan(
  gradeId: string,
  { enabled, userId }: { enabled: boolean; userId?: string }
) {
  const query = useQuery<ReviewedPlan, ResponseError>({
    queryKey: [...JOB_ROLES_KEY, "plan", gradeId, userId ?? null],
    queryFn: () => readJobRolesPlan(gradeId, userId),
    enabled: enabled && Boolean(gradeId),
    // Somebody else can change a role or a list at any time.
    staleTime: 0,
  });
  useEffect(() => {
    if (query.error) reportError(query.error, "job-roles-plan");
  }, [query.error]);
  return query;
}
