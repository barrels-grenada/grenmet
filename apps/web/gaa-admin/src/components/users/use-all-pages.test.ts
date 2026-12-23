import type { ResponseError, UserPublic } from "@barrelsgd/api-client";
import { authGetUsersQueryKey } from "@barrelsgd/api-client";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { Pages } from "@/lib/read-pages";
import { onceMoreUnlessRefused, rememberUser } from "./use-all-pages";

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

describe("onceMoreUnlessRefused", () => {
  it.each([
    [401, 0, false],
    [403, 0, false],
    [503, 0, true],
    [503, 1, false],
    [undefined, 0, true],
  ])(
    "after status %s and %i earlier failures: %s",
    (status, failures, again) => {
      expect(onceMoreUnlessRefused(failures, { status } as ResponseError)).toBe(
        again
      );
    }
  );
});

describe("rememberUser", () => {
  it("changes a person in their place", () => {
    const client = listOf(person("u-1"), person("u-2"), person("u-3"));
    rememberUser(client)(person("u-2", false), "is_active");
    expect(client.getQueryData(KEY)).toEqual({
      gap: null,
      items: [person("u-1"), person("u-2", false), person("u-3")],
      total: 3,
    });
  });

  it("adds a person whom the last reading did not bring, and counts them", () => {
    const client = listOf(person("u-1"));
    rememberUser(client)(person("u-2"), "is_active");
    expect(client.getQueryData(KEY)).toEqual({
      gap: null,
      items: [person("u-1"), person("u-2")],
      total: 2,
    });
  });

  it("makes no list of one person when none was read", () => {
    const client = new QueryClient();
    rememberUser(client)(person("u-1"), "is_active");
    expect(client.getQueryData(KEY)).toBeUndefined();
  });

  it("leaves the list of a later visit as it is", () => {
    const client = listOf(person("u-1"));
    const remember = rememberUser(client);
    // The page is left and opened again. Its new list can be newer than this change.
    client.removeQueries({ queryKey: KEY });
    const next = { gap: null, items: [person("u-1")], total: 1 };
    client.setQueryData<Pages<UserPublic>>(KEY, next);
    remember(person("u-1", false), "is_active");
    expect(client.getQueryData(KEY)).toEqual(next);
  });

  it("writes only what the change was about, when its answer comes late", () => {
    const before = { ...person("u-1"), cms_access: "none" } as UserPublic;
    const client = listOf(before);
    const cms = rememberUser(client);
    const account = rememberUser(client);
    // The account is deactivated after the CMS change, and answered before it.
    account({ ...before, cms_access: "writer", is_active: false }, "is_active");
    cms({ ...before, cms_access: "writer" }, "cms_access");
    expect(client.getQueryData<Pages<UserPublic>>(KEY)?.items).toEqual([
      { ...before, cms_access: "writer", is_active: false },
    ]);
  });
});
