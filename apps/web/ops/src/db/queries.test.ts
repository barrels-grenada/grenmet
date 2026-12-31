import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const cookieJar = vi.hoisted(() => ({ background: false }));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        if (name === "ops_session") return { value: "secret" };
        return name === "bg_refresh" && cookieJar.background
          ? { value: "1" }
          : undefined;
      },
    }),
  headers: () => Promise.resolve(new Headers()),
}));

import {
  getJanitorialAccess,
  getJanitorialProblems,
} from "./janitorial/queries";
import {
  getRequisition,
  getRequisitions,
  getStoresAccessOrNull,
} from "./stores/queries";
import { getCurrentTimetable, getRunBoard } from "./transport/queries";

const USER = {
  email: "a@b.test",
  full_name: "Ada",
  id: "11111111-1111-4111-8111-111111111111",
  is_active: true,
  is_superuser: false,
};
const BOARD = {
  checkedAt: "2026-12-26T12:00:00Z",
  day: "2026-12-26",
  lostAssignments: [],
  runs: [],
};
const LATER = "2026-12-30T20:00:00Z";
const EXCHANGE = {
  access_token: "token",
  access_token_expires_at: LATER,
  session: {
    client_type: "browser",
    created_at: LATER,
    expires_at: LATER,
    id: "22222222-2222-4222-8222-222222222222",
    is_current: true,
    last_used_at: LATER,
    updated_at: LATER,
    user_id: USER.id,
  },
  session_expires_at: LATER,
  token_type: "bearer",
  user: USER,
};
let answer: () => Response;
const reads: { headers: Headers; url: URL }[] = [];

beforeEach(() => {
  reads.length = 0;
  cookieJar.background = false;
  vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname.includes("/auth/")) {
      return Promise.resolve(Response.json(EXCHANGE));
    }
    reads.push({ headers: new Headers(init?.headers), url });
    return Promise.resolve(answer());
  });
  return () => vi.unstubAllGlobals();
});

it("reads as the person, with the token and without the cookie", async () => {
  answer = () => Response.json(BOARD);
  await expect(getRunBoard("2026-12-26")).resolves.toMatchObject({ runs: [] });
  const [{ headers, url } = { headers: new Headers(), url: new URL("x:") }] =
    reads;
  expect(`${url.pathname}${url.search}`).toBe(
    "/api/v1/transport/admin/runs?day=2026-12-26"
  );
  expect(headers.get("authorization")).toBe("Bearer token");
  expect(headers.has("cookie")).toBe(false);
  expect(headers.has("x-background-request")).toBe(false);
});

it("says so when the page renders itself again", async () => {
  cookieJar.background = true;
  answer = () => Response.json([]);
  await getJanitorialProblems({ limit: 200, status: "open" });
  expect(reads[0]?.url.search).toBe("?limit=200&offset=0&status=open");
  expect(reads[0]?.headers.get("x-background-request")).toBe("1");
});

it("asks the stores for several statuses at once", async () => {
  answer = () => Response.json({ count: 0, data: [], page: 1, size: 20 });
  await getRequisitions({ statuses: ["APPROVED", "PARTIALLY_DELIVERED"] });
  expect(reads[0]?.url.searchParams.getAll("status")).toEqual([
    "APPROVED",
    "PARTIALLY_DELIVERED",
  ]);
});

describe("an answer without the data", () => {
  const refuse = (status: number) => {
    answer = () => Response.json({ detail: "No" }, { status });
  };

  it("is nothing when there is no timetable or requisition", async () => {
    refuse(404);
    await expect(getCurrentTimetable()).resolves.toBeNull();
    await expect(getRequisition("r1")).resolves.toBeNull();
  });

  it("is no access to the stores without a staff record or a role", async () => {
    refuse(403);
    await expect(getStoresAccessOrNull()).resolves.toBeNull();
  });

  it("opens the stores with an API from before the department's name", async () => {
    const access = {
      can_approve: false,
      can_manage: false,
      can_request: true,
      can_view: true,
      department_id: "dep_example",
      organisation_id: "org_example",
    };
    answer = () => Response.json(access);
    await expect(getStoresAccessOrNull()).resolves.toMatchObject({
      can_view: true,
    });
  });

  it("is an error everywhere else, never an empty list", async () => {
    refuse(500);
    await expect(getCurrentTimetable()).rejects.toThrow();
    await expect(getStoresAccessOrNull()).rejects.toThrow();
    await expect(getJanitorialAccess()).rejects.toThrow();
  });
});
