import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

type Post = (
  request: Request,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>;

const modules = Object.entries(
  import.meta.glob<{ POST?: Post }>("/src/app/**/route.{ts,tsx}", {
    eager: true,
  })
);
const all = modules.flatMap(([path, { POST }]) =>
  POST ? [{ path, POST }] : []
);
const sources = Object.entries(
  import.meta.glob<string>("/src/**/*.{ts,tsx}", {
    eager: true,
    import: "default",
    query: "?raw",
  })
).filter(([path]) => !path.includes(".test."));
const SERVER_ACTION = /["']use server["']/u;

/** These write nothing in a person's name. The lock names its account to the API. */
const NO_FORM = [
  "/src/app/auth/lock/route.ts",
  "/src/app/auth/logout/route.ts",
  "/src/app/csp-report/route.ts",
];
/** The scripts of the service pages name their account in a header: its own test. */
const SERVICE_CALLS = "/src/app/api/v1/[...path]/route.ts";
/** A photo has no fields: a header names the writer (`photos.test.ts`). */
const PHOTO = "/src/app/api/photos/[org]/route.ts";
const routes = all.filter(
  ({ path }) =>
    path !== SERVICE_CALLS && path !== PHOTO && !NO_FORM.includes(path)
);
const TYPED = "Words of the first person";

const ORIGIN = "https://ops.barrels.gd";
const shared = {
  change: "stage",
  id: "x_1",
  kind: "assets",
  logId: "olg_1",
  org: "gaa",
  part: "duties",
  programme: "safety",
};
/** A step has to exist, or the address answers "not found". */
const STEPS = [
  ["/checklists/", "move"],
  ["/findings/", "solve"],
  ["/tickets/", "assign"],
  ["/vehicles/", "release"],
  ["/keys/", "take-back"],
  ["/passes/", "revoke"],
  ["/tenancies/register/", "list"],
  ["/tenancies/", "start"],
  ["/security/register/", "post"],
  ["/security/", "leave"],
  ["/budget/register/", "ask"],
  ["/budget/", "send"],
] as const;
const paramsOf = (path: string) =>
  Promise.resolve({
    ...shared,
    ...(path.includes("/purchase-orders/")
      ? { action: "approve", id: "10000000-0000-4000-8000-000000000001" }
      : {}),
    step: STEPS.find(([part]) => path.includes(part))?.[1] ?? "pause",
  });
const api = vi.fn();
const refusals: {
  body: Record<string, string>;
  kind: string;
  status: number;
  words: string;
}[] = [
  {
    body: { note: TYPED, title: TYPED, writer: "user-b" },
    kind: "other-person",
    status: 403,
    words: "Somebody else signed in",
  },
  {
    body: { note: TYPED, title: TYPED },
    kind: "out-of-date",
    status: 422,
    words: "This page is out of date",
  },
];

function post(body: Record<string, string>, json: boolean) {
  return new Request(`${ORIGIN}/api/org/gaa/any`, {
    body: json ? JSON.stringify(body) : new URLSearchParams(body),
    headers: {
      host: "ops.barrels.gd",
      origin: ORIGIN,
      ...(json ? { "content-type": "application/json" } : {}),
    },
    method: "POST",
  });
}

beforeEach(() => {
  api.mockReset();
  vi.stubGlobal("fetch", api);
  getSession.mockResolvedValue({ accessToken: "tok", userId: "user-a" });
  return () => vi.unstubAllGlobals();
});

it("finds the write routes", () => {
  expect(routes.length).toBeGreaterThanOrEqual(21);
  expect(all).toHaveLength(routes.length + NO_FORM.length + 2);
});

it("knows no other way to write", () => {
  const others = modules
    .filter(([path]) => path !== SERVICE_CALLS)
    .flatMap(([path, methods]) =>
      ["PUT", "PATCH", "DELETE"]
        .filter((method) => method in methods)
        .map((method) => `${method} ${path}`)
    );
  const actions = sources.filter(([, code]) => SERVER_ACTION.test(code));
  expect(sources.length).toBeGreaterThan(modules.length);
  expect(others).toEqual([]);
  expect(actions.map(([path]) => path)).toEqual([]);
});

describe.each(routes)("$path", ({ path, POST }) => {
  it.each(refusals)("answers $kind to a script", async (refusal) => {
    const response = await POST(post(refusal.body, true), {
      params: paramsOf(path),
    });
    expect(api).not.toHaveBeenCalled();
    expect(response.status).toBe(refusal.status);
    expect(await response.json()).toMatchObject({ kind: refusal.kind });
  });

  it.each(refusals)("answers $kind to a plain post", async (refusal) => {
    const response = await POST(post(refusal.body, false), {
      params: paramsOf(path),
    });
    expect(api).not.toHaveBeenCalled();
    const cookies = response.headers.get("set-cookie") ?? "";
    const page = await response.text();
    // Most forms go back with a code; a safety form is answered in place.
    if (response.status === 303) {
      const flash = path.endsWith("/[org]/log/route.ts")
        ? "ops_log_flash"
        : "ops_flash";
      expect(cookies).toContain(`${flash}=${refusal.kind}.`);
    } else {
      expect(response.status).toBe(refusal.status);
      expect(page).toContain(refusal.words);
      expect(page).toContain("What was typed is not shown here.");
    }
    expect(cookies).not.toContain("ops_draft");
    expect(cookies).not.toContain("ops_log_draft");
    expect(page).not.toContain(TYPED);
  });
});
