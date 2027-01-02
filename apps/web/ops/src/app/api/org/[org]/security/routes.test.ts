import { afterEach, beforeEach, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import { withRequestBodyLimit } from "@barrelsgd/ui/lib/request-body-limit";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { mayBeLarge } from "@/lib/photo-rules";
import {
  largeFormBodyLimit,
  PROXY_BODY_LIMIT_BYTES,
} from "@/lib/proxy-body-limit";
import { config } from "@/proxy";
import { ID, keeps, request, stubFastApi } from "@/test/plain-post";
import { POST as step } from "./[part]/[id]/[step]/route";
import { POST as register } from "./register/[step]/route";

const POINT = "00000000-0000-4000-8000-0000000000bb";
const down = () => new Response(null, { status: 500 });

const press = (part: string, name: string, body: Record<string, string>) =>
  step(request(`security/${part}/${ID}/${name}`, body), {
    params: Promise.resolve({ id: ID, org: "gaa", part, step: name }),
  });
const make = (name: string, body: Record<string, string>) =>
  register(request(`security/register/${name}`, body), {
    params: Promise.resolve({ org: "gaa", step: name }),
  });

beforeEach(() => {
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
});
afterEach(() => vi.unstubAllGlobals());

it("relieves a person with what they passed on", async () => {
  const writes = stubFastApi(down);
  await press("posts", "take", {
    note: " Quiet ",
    relieves: POINT,
    shown: "TGPY",
  });
  expect(writes).toEqual([
    {
      body: { note: "Quiet", post_id: ID, relieves: POINT },
      call: "POST /guarding/org/duties",
    },
  ]);
});

it("sends a problem with its text, and a point in order without any", async () => {
  const writes = stubFastApi(down);
  await press("rounds", "point", { point: POINT, result: "ok", text: "Old" });
  await press("rounds", "point", {
    point: POINT,
    result: "problem",
    text: "Something to report",
  });
  expect(writes.map(({ body }) => body)).toEqual([
    { result: "ok", text: null },
    { result: "problem", text: "Something to report" },
  ]);
  const refused = await press("rounds", "point", {
    point: POINT,
    result: "problem",
    text: " ",
  });
  expect(refused.status).toBe(422);
  expect(writes).toHaveLength(2);
});

it("reads the time of a report as Grenada time and sends it once", async () => {
  const writes = stubFastApi(down);
  await make("report", {
    airport: "TGPY",
    happened_at: "2026-12-27T08:15",
    kind: "threat",
    place: "Hall",
    request: POINT,
    text: "Words",
  });
  expect(writes).toEqual([
    {
      body: {
        action_taken: null,
        airport: "TGPY",
        happened_at: "2026-12-27T08:15:00-04:00",
        kind: "threat",
        place: "Hall",
        text: "Words",
      },
      call: "POST /guarding/org/reports",
    },
  ]);
});

it("gives a refused text back on the page, never in the address", async () => {
  stubFastApi();
  const response = await press("reports", "close", { outcome: "It <ended>" });
  expect(response.status).toBe(409);
  expect(response.headers.get("location")).toBeNull();
  await keeps(
    response,
    `/gaa/security/reports/${ID}`,
    "The card is out.",
    "It &lt;ended&gt;"
  );
});

it("sends the ticked airports with those the page showed", async () => {
  const writes = stubFastApi(down);
  await press("staff", "airports", { at_TGPZ: "on", shown: "TGPY,TGPZ" });
  await press("staff", "airports", { shown: "" });
  expect(writes).toEqual([
    {
      body: { airports: ["TGPZ"], shown: ["TGPY", "TGPZ"] },
      call: `PUT /guarding/org/setup/staff/${ID}`,
    },
    {
      body: { airports: [], shown: [] },
      call: `PUT /guarding/org/setup/staff/${ID}`,
    },
  ]);
});

it("makes one point of each line that says something", async () => {
  const writes = stubFastApi(down);
  await make("patrol", {
    airport: "TGPY",
    name: "Patrol A",
    per_shift: "",
    points: " Point 1 \r\n\r\nPoint 2\n",
  });
  expect(writes[0]?.body).toEqual({
    airport: "TGPY",
    name: "Patrol A",
    per_shift: null,
    points: ["Point 1", "Point 2"],
  });
});

it("knows no step or record that is not in the table", async () => {
  const writes = stubFastApi();
  for (const [part, name] of [
    ["reports", "delete"],
    ["shifts", "start"],
    ["constructor", "take"],
  ] as const) {
    expect((await press(part, name, {})).status).toBe(404);
  }
  expect((await make("shiftx", {})).status).toBe(404);
  expect(writes).toEqual([]);
});

it("keeps only a known report airport through sign-in or a refused plain post", async () => {
  const back = "/gaa/security/reports/new";
  const post = (code: string) =>
    register(
      request(`security/register/report?airport=${code}`, { airport: "TGPZ" }),
      {
        params: Promise.resolve({ org: "gaa", step: "report" }),
      }
    );
  await keeps(await post("TGPY"), `${back}?airport=TGPZ`);
  getSession.mockResolvedValue(null);
  for (const code of ["TGPZ", "ZZZZ"]) {
    const response = await post(code);
    const url = new URL(response.headers.get("location") ?? "");
    expect(url.searchParams.get("returnTo")).toBe(
      code === "TGPZ" ? `${back}?airport=TGPZ` : back
    );
    expect(response.headers.get("set-cookie")).toContain(
      "ops_lost.gaa.security.reports.new="
    );
  }
});

it.each(["plain", "json"])(
  "sends two full Unicode texts in the %s report",
  async (kind) => {
    const writes = stubFastApi(down);
    const body = {
      airport: "TGPY",
      happened_at: "2026-12-27T08:15",
      kind: "threat",
      place: "Hall",
      request: POINT,
      text: "𐐀".repeat(5000),
      action_taken: "𐐀".repeat(5000),
    };
    const plain = request("security/register/report?airport=TGPY", body);
    const req =
      kind === "plain"
        ? plain
        : new Request(plain.url, {
            method: "POST",
            headers: {
              host: "ops.barrels.gd",
              origin: new URL(plain.url).origin,
              "content-type": "application/json",
            },
            body: JSON.stringify({ ...body, writer: "u-me" }),
          });
    req.headers.set("cookie", "ops_session=example");
    const limit = largeFormBodyLimit(req);
    expect(mayBeLarge(req)).toBe(true);
    expect(limit).toBeGreaterThan(PROXY_BODY_LIMIT_BYTES);
    const response = await withRequestBodyLimit(
      (limited) =>
        register(limited, {
          params: Promise.resolve({ org: "gaa", step: "report" }),
        }),
      limit ?? PROXY_BODY_LIMIT_BYTES
    )(req, {}, {});

    expect(response.status).toBe(502);
    expect(writes[0]?.body).toMatchObject({
      text: body.text,
      action_taken: body.action_taken,
    });
  }
);

it("bypasses the small Next buffer only on the exact report path", () => {
  const url = "/api/org/gaa/security/register/report";
  expect(
    largeFormBodyLimit(request("security/register/post", {}))
  ).toBeUndefined();
  expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
  expect(unstable_doesMiddlewareMatch({ config, url: `${url}-extra` })).toBe(
    true
  );
});
