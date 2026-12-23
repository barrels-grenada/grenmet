import type {
  ResponseError,
  RolePublic,
  UserPublic,
} from "@barrelsgd/api-client";
import {
  authGetRoleAssignmentsQueryKey,
  authGetRoles,
  authGetRolesQueryKey,
  authGetUsers,
  authGetUsersQueryKey,
} from "@barrelsgd/api-client";
import type { QueryClient } from "@tanstack/react-query";
import { matchQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { Pages } from "@/lib/read-pages";
import { readPages } from "@/lib/read-pages";

// The keys start with the generated ones, so invalidating a list refreshes these.
// readPages retries each page itself. Never replay a refused list.

/** The reader is not signed in any more (401), or may not read this (403). */
export type Refusal = 401 | 403;

export function refusalOf(error: unknown): Refusal | null {
  if (!error || typeof error !== "object" || !("status" in error)) return null;
  return error.status === 401 || error.status === 403 ? error.status : null;
}

/** For a list that is not paged: once more after a failure, but never after a refusal. */
export function onceMoreUnlessRefused(
  failures: number,
  error: ResponseError
): boolean {
  return !refusalOf(error) && failures < 1;
}

const ALL_USERS = [...authGetUsersQueryKey({}), "all-pages"];
const ALL_ROLES = [...authGetRolesQueryKey({}), "all-pages"];

// What the staff page reads. A key also matches the longer ones: the pages of a list, and
// the roles of one person.
const STAFF_LISTS = [
  authGetUsersQueryKey({}),
  authGetRolesQueryKey({}),
  authGetRoleAssignmentsQueryKey({}),
];

/**
 * Tells when one of the staff lists is refused, whoever on the page read it. By then all
 * of them are dropped. The cache says it here before it tells the screens, so no old row is
 * drawn beside the refusal.
 */
export function useStaffRefusal(onRefusal: (refusal: Refusal) => void) {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "error") return;
        const refusal = refusalOf(event.action.error);
        const { query } = event;
        if (
          !(
            refusal &&
            STAFF_LISTS.some((queryKey) => matchQuery({ queryKey }, query))
          )
        ) {
          return;
        }
        for (const queryKey of STAFF_LISTS) {
          queryClient.removeQueries({ queryKey });
        }
        onRefusal(refusal);
      }),
    [queryClient, onRefusal]
  );
}

/**
 * For a read past the cache that was refused, also when it ends after the page was left:
 * drops all staff lists. Those on the screen are read anew, and the page hears of it when
 * that is refused as well.
 */
export function readStaffAnew(queryClient: QueryClient) {
  for (const queryKey of STAFF_LISTS) queryClient.resetQueries({ queryKey });
}

/**
 * Puts a person as the API returned them after a change into the list, also when the last
 * reading did not bring them. The list is read again after a change too, but that can fail,
 * and then the old state would stay in the table and in Manage.
 */
export function rememberUser(queryClient: QueryClient, changed: UserPublic) {
  queryClient.setQueryData<Pages<UserPublic>>(ALL_USERS, (list) => {
    if (!list) return;
    const items = list.items.map((user) =>
      user.id === changed.id ? changed : user
    );
    if (!items.includes(changed)) items.push(changed);
    return { ...list, items, total: Math.max(list.total, items.length) };
  });
}

export function useAllUsers() {
  return useQuery<Pages<UserPublic>, ResponseError>({
    queryKey: ALL_USERS,
    retry: false,
    queryFn: ({ signal }) =>
      readPages((page, size) =>
        authGetUsers({
          query: { page, size },
          signal,
          throwOnError: true,
        }).unwrap()
      ),
  });
}

export function useAllRoles() {
  return useQuery<Pages<RolePublic>, ResponseError>({
    queryKey: ALL_ROLES,
    retry: false,
    queryFn: ({ signal }) =>
      readPages((page, size) =>
        authGetRoles({
          query: { page, size },
          signal,
          throwOnError: true,
        }).unwrap()
      ),
  });
}
