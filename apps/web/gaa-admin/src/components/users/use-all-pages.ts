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
import { twoStepProblem } from "./superuser-action-error";

// The keys start with the generated ones, so invalidating a list refreshes these.
// readPages retries each page itself. Never replay a refused list.

/** A refused read (including a 403 that requires two-step sign-in). */
export type Refusal = 401 | 403;

export function refusalOf(error: unknown): Refusal | null {
  if (!error || typeof error !== "object" || !("status" in error)) return null;
  return error.status === 401 || error.status === 403 ? error.status : null;
}

/**
 * The refusal that takes a page away: the reader is not signed in any more, or may not read
 * this. Not when only the two-step sign-in is missing: the page then says how to sign in, and
 * what is typed stays.
 */
export function endedAccess(error: unknown): Refusal | null {
  return twoStepProblem(error) ? null : refusalOf(error);
}

/** For a list that is not paged: once more after a failure, but never after a refusal. */
export function onceMoreUnlessRefused(
  failures: number,
  error: ResponseError
): boolean {
  return !refusalOf(error) && failures < 1;
}

/**
 * The staff lists are kept only while a screen uses them. Every visit reads them anew, so
 * nobody comes back to rows that they may not see any more, whatever happened in between.
 * A closed Manage still uses the roles of its person, until another one is opened.
 */
export const ONLY_ON_SCREEN = { gcTime: 0, staleTime: 0 } as const;

export const STAFF_LIST_OPTIONS = {
  ...ONLY_ON_SCREEN,
  refetchOnReconnect: (query: { state: { error: unknown } }) =>
    !refusalOf(query.state.error),
};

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
 * Ends access when one of the staff lists is refused, whoever on the page read it.
 * A two-step refusal leaves the session and any open form in place.
 */
export function useStaffRefusal(onRefusal: (refusal: Refusal) => void) {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "error") return;
        const refusal = endedAccess(event.action.error);
        const { query } = event;
        if (
          refusal &&
          STAFF_LISTS.some((queryKey) => matchQuery({ queryKey }, query))
        ) {
          onRefusal(refusal);
        }
      }),
    [queryClient, onRefusal]
  );
}

/**
 * To call before a change. What it returns puts into the list what the change was about,
 * as the API answered, and the person when the last reading did not bring them. The list is
 * read again after a change too, but that can fail, and then the old state would stay in the
 * table and in Manage. An answer can come late. So it writes nothing else about the person,
 * and nothing on the next visit, which has a list of its own.
 */
export function rememberUser(queryClient: QueryClient) {
  const find = () =>
    queryClient.getQueryCache().find({ exact: true, queryKey: ALL_USERS });
  const visit = find();
  return (
    changed: UserPublic,
    about: "cms_access" | "cms_signal_access" | "is_active"
  ) => {
    if (find() !== visit) return;
    queryClient.setQueryData<Pages<UserPublic>>(ALL_USERS, (list) => {
      if (!list) return;
      const known = list.items.some((user) => user.id === changed.id);
      const items = known
        ? list.items.map((user) =>
            user.id === changed.id ? { ...user, [about]: changed[about] } : user
          )
        : [...list.items, changed];
      return { ...list, items, total: Math.max(list.total, items.length) };
    });
  };
}

export function useAllUsers() {
  return useQuery<Pages<UserPublic>, ResponseError>({
    ...STAFF_LIST_OPTIONS,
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
    ...STAFF_LIST_OPTIONS,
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
