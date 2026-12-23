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
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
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
const ALL_ROLES = [...authGetRolesQueryKey({}), "all-pages"];

/**
 * Takes a list out of the cache when it is refused. A query keeps its old data beside an
 * error, and only its last error: after a later failure, or on the next visit, the rows
 * would come back to somebody who may not read them any more.
 */
export function useForgetRefused(
  queryKey: QueryKey,
  error: ResponseError | null
) {
  const queryClient = useQueryClient();
  const refused = error?.status === 403;
  useEffect(() => {
    if (!refused) return;
    queryClient
      .getQueryCache()
      .find({ exact: true, queryKey })
      ?.setState({ data: undefined, dataUpdatedAt: 0 });
  }, [queryClient, queryKey, refused]);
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
  const query = useQuery<Pages<UserPublic>, ResponseError>({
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
  useForgetRefused(ALL_USERS, query.error);
  return query;
}

export function useAllRoles() {
  const query = useQuery<Pages<RolePublic>, ResponseError>({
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
  useForgetRefused(ALL_ROLES, query.error);
  return query;
}
