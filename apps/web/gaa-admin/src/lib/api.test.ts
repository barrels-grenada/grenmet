import { hrCreateLeaveRequest } from "@barrelsgd/api-client";
import { afterEach, expect, it, vi } from "vitest";
import { initApiClient, nameAccountOfTab } from "./api";

afterEach(() => vi.unstubAllGlobals());

it("names the account that opened the tab on the calls of the shared client", async () => {
  const fetcher = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("window", globalThis);
  initApiClient();
  nameAccountOfTab("account-ann");
  nameAccountOfTab("account-ben");

  await hrCreateLeaveRequest({
    baseURL: "http://localhost",
    body: {} as never,
    throwOnError: false,
  });

  const [input, init] = fetcher.mock.calls[0] as unknown as [
    Request | string,
    RequestInit | undefined,
  ];
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined)
  );
  expect(headers.get("x-page-account")).toBe("account-ann");
});
