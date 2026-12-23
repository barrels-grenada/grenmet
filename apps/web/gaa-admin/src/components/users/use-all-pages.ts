import type {
  ResponseError,
  RolePublic,
  UserPublic,
} from "@barrelsgd/api-client";
import {
  authGetRoles,
  authGetRolesQueryKey,
  authGetUsers,
  authGetUsersQueryKey,
} from "@barrelsgd/api-client";
import type { QueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import type { Pages } from "@/lib/read-pages";
import { readPages } from "@/lib/read-pages";

// The keys start with the generated ones, so invalidating a list refreshes these.
// readPages retries each page itself. Never replay a refused list.

/** For a list that is not paged: once more after a failure, but never after a refusal. */
export function onceMoreUnlessRefused(
  failures: number,
  error: ResponseError
): boolean {
  return error.status !== 401 && error.status !== 403 && failures < 1;
}

const ALL_USERS = [...authGetUsersQueryKey({}), "all-pages"];

/**
 * Puts a person as the API returned them after a change into the list, also when the last
 * reading did not bring them. The list is read again after a change too, but that can fail,
 * and then the old state would stay in the table and in Manage. It keeps the time of its
 * last reading, because this is none.
 */
export function rememberUser(queryClient: QueryClient, changed: UserPublic) {
  queryClient.setQueryData<Pages<UserPublic>>(
    ALL_USERS,
    (list) => {
      if (!list) return;
      const items = list.items.map((user) =>
        user.id === changed.id ? changed : user
      );
      if (!items.includes(changed)) items.push(changed);
      return { ...list, items, total: Math.max(list.total, items.length) };
    },
    { updatedAt: queryClient.getQueryState(ALL_USERS)?.dataUpdatedAt }
  );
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
    queryKey: [...authGetRolesQueryKey({}), "all-pages"],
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
