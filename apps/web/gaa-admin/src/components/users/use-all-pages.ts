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
import { useQuery } from "@tanstack/react-query";
import type { Pages } from "@/lib/read-pages";
import { readPages } from "@/lib/read-pages";

// The keys start with the generated ones, so invalidating a list refreshes these.
// readPages retries each page itself. Never replay a refused list.

export function useAllUsers() {
  return useQuery<Pages<UserPublic>, ResponseError>({
    queryKey: [...authGetUsersQueryKey({}), "all-pages"],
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
