import { afterEach, beforeEach, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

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
    text: "Cut",
  });
  expect(writes.map(({ body }) => body)).toEqual([
    { result: "ok", text: null },
    { result: "problem", text: "Cut" },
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
