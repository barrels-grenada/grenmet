import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "https://api.test",
    authApiPrefix: "/api/v1",
  }),
}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import {
  closeIncident,
  createLogComment,
  createTimelineEntry,
  getIncident,
  getLogEntry,
  listLogEntries,
  openIncident,
} from "@/lib/api";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

const BAD = ["..", "../x", "a/b", "a%2fb", "a b", "", "a.b", "x".repeat(101)];

describe("ids from the address", () => {
  it.each(BAD)("are refused with 404 before proxying: %j", async (bad) => {
    const calls: (() => Promise<unknown>)[] = [
      () => getIncident("tok", "org-1", bad),
      () => openIncident("tok", "org-1", bad),
      () => closeIncident("tok", "org-1", bad),
      () => createTimelineEntry("tok", "org-1", bad, { text: "x" }),
      () => getLogEntry("tok", "org-1", bad),
      () => createLogComment("tok", "org-1", bad, { text: "x" }),
      () => listLogEntries("tok", "org-1", bad, {}),
    ];
    for (const call of calls) {
      await expect(Promise.resolve().then(call)).rejects.toMatchObject({
        status: 404,
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets a real id through to the API path", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 500 }));
    await expect(
      getIncident("tok", "org-1", "inc_0123456789abcdef")
    ).rejects.toMatchObject({ status: 500 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.test/api/v1/incidents/org/incidents/inc_0123456789abcdef"
    );
  });
});
