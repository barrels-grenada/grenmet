import {
  authGetOnboardingStatusQueryKey,
  authGetRoleAssignmentsQueryKey,
  authGetUsersQueryKey,
  hrGetHrEmploymentQueryKey,
  hrGetPeriodQueryKey,
  hrListDepartmentMembersQueryKey,
  hrListPeriodsQueryKey,
} from "@barrelsgd/api-client";
import type { QueryClient } from "@tanstack/react-query";

/**
 * Centralized "what HR queries depend on what" so mutations refresh exactly the
 * views that changed, instead of a blanket `invalidateQueries()` (which refetches
 * the whole app) or hand-rolled, drift-prone key lists per component.
 *
 * Each helper invalidates a targeted set of generated query keys; shared
 * reference-data reads use identical keys across components, so one invalidation
 * refreshes every consumer of that data at once.
 */

/**
 * Reads these again after a change. A first reading that is still under way is started
 * anew: the library would keep it, and its answer can be from before the change.
 */
export function invalidateKeys(
  queryClient: QueryClient,
  keys: readonly (readonly unknown[])[]
): Promise<void> {
  return Promise.all(
    keys.map(async (queryKey) => {
      await queryClient.cancelQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey });
    })
  ).then(() => undefined);
}

/**
 * After an account was deactivated or reactivated, or when that is not known: the table,
 * what the person can sign in to, and the roles, because the account decides which count.
 */
export function invalidateAfterAccountChange(
  queryClient: QueryClient,
  userId: string
): Promise<void> {
  return invalidateKeys(queryClient, [
    authGetUsersQueryKey({}),
    authGetOnboardingStatusQueryKey({ path: { user_id: userId } }),
    authGetRoleAssignmentsQueryKey({}),
  ]);
}

/** After a staff member's employment record (department/status/…) changes. */
export function invalidateAfterEmploymentChange(
  queryClient: QueryClient,
  opts: { userId: string; departmentIds: (string | undefined)[] }
): Promise<void> {
  const departmentKeys = Array.from(
    new Set(opts.departmentIds.filter((id): id is string => Boolean(id)))
  ).map((id) =>
    hrListDepartmentMembersQueryKey({ path: { department_id: id } })
  );
  return invalidateKeys(queryClient, [
    hrGetHrEmploymentQueryKey({
      path: { user_id: opts.userId },
    }),
    authGetUsersQueryKey({}),
    ...departmentKeys,
  ]);
}

/** After onboarding a new user (account + role assignments + employment). */
export function invalidateAfterUserOnboard(
  queryClient: QueryClient,
  opts: { departmentId?: string }
): Promise<void> {
  const departmentKeys = opts.departmentId
    ? [
        hrListDepartmentMembersQueryKey({
          path: { department_id: opts.departmentId },
        }),
      ]
    : [];
  return invalidateKeys(queryClient, [
    authGetUsersQueryKey({}),
    authGetRoleAssignmentsQueryKey({}),
    ...departmentKeys,
  ]);
}

/** After importing a grid roster into a department's period. */
export function invalidateAfterRosterImport(
  queryClient: QueryClient,
  opts: { departmentId: string; periodId?: string }
): Promise<void> {
  const keys: (readonly unknown[])[] = [
    hrListPeriodsQueryKey({
      query: {
        department_id: opts.departmentId,
      },
    }),
    hrListDepartmentMembersQueryKey({
      path: { department_id: opts.departmentId },
    }),
  ];
  if (opts.periodId) {
    keys.push(
      hrGetPeriodQueryKey({
        path: { period_id: opts.periodId },
      })
    );
  }
  return invalidateKeys(queryClient, keys);
}

/**
 * After adding, editing or cancelling a department calendar entry.
 *
 * The calendar is read one window at a time, so the generated key carries the
 * date range and a full key would only refresh the month the mutation happened
 * to be viewing. Matching on the URL prefix alone refreshes every cached
 * window, which is what "the calendar changed" actually means.
 */
export function invalidateAfterCalendarEventChange(
  queryClient: QueryClient
): Promise<void> {
  return invalidateKeys(queryClient, [[{ url: "/api/v1/hr/calendar/events" }]]);
}
