import type { UserPublic } from "@barrelsgd/api-client";
import { authGetUsersQueryKey } from "@barrelsgd/api-client";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { Pages } from "@/lib/read-pages";
import { rememberUser } from "./use-all-pages";

const KEY = [...authGetUsersQueryKey({}), "all-pages"];
const person = (id: string, is_active = true) =>
  ({ id, is_active }) as UserPublic;

function listOf(...items: UserPublic[]) {
  const client = new QueryClient();
  client.setQueryData<Pages<UserPublic>>(KEY, {
    gap: null,
    items,
    total: items.length,
  });
  return client;
}

describe("rememberUser", () => {
  it("changes a person in their place", () => {
    const client = listOf(person("u-1"), person("u-2"), person("u-3"));
    rememberUser(client, person("u-2", false));
    expect(client.getQueryData(KEY)).toEqual({
      gap: null,
      items: [person("u-1"), person("u-2", false), person("u-3")],
      total: 3,
    });
  });

  it("adds a person whom the last reading did not bring, and counts them", () => {
    const client = listOf(person("u-1"));
    rememberUser(client, person("u-2"));
    expect(client.getQueryData(KEY)).toEqual({
      gap: null,
      items: [person("u-1"), person("u-2")],
      total: 2,
    });
  });

  it("makes no list of one person when none was read", () => {
    const client = new QueryClient();
    rememberUser(client, person("u-1"));
    expect(client.getQueryData(KEY)).toBeUndefined();
  });
});
