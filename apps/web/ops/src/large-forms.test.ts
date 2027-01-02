import { expect, it, vi } from "vitest";

const save = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ kind: "ok", message: "Saved." })
);
const finish = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ kind: "ok", message: "Finished." })
);
const saved = vi.hoisted(() => ({
  addList: vi.fn().mockResolvedValue({ kind: "ok", message: "Saved." }),
  publishConditions: vi
    .fn()
    .mockResolvedValue({ kind: "ok", message: "Saved." }),
  submitCheck: vi.fn().mockResolvedValue({ kind: "ok", message: "Saved." }),
}));

vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "tok", userId: "u-me" }),
}));
vi.mock("@/lib/tenancies/steps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tenancies/steps")>()),
  saveCheck: save,
}));
vi.mock("@/lib/inspections/data", () => ({ finishInspection: finish }));
vi.mock("@/lib/fleet/steps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/fleet/steps")>()),
  submitCheck: saved.submitCheck,
}));
vi.mock("@/lib/tenancies/registers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tenancies/registers")>()),
  addList: saved.addList,
}));
vi.mock("@/lib/passes/steps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/passes/steps")>()),
  publishConditions: saved.publishConditions,
}));

import { withRequestBodyLimit } from "@barrelsgd/ui/lib/request-body-limit";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { POST as finishPost } from "./app/api/org/[org]/inspections/[id]/finish/route";
import { POST as conditionsPost } from "./app/api/org/[org]/passes/conditions/route";
import { POST as savePost } from "./app/api/org/[org]/tenancies/[id]/[step]/route";
import { POST as listPost } from "./app/api/org/[org]/tenancies/register/[step]/route";
import { POST as vehiclePost } from "./app/api/org/[org]/vehicles/[id]/[step]/route";

import { mayBeLarge } from "./lib/photo-rules";
import {
  largeFormBodyLimit,
  PROXY_BODY_LIMIT_BYTES,
} from "./lib/proxy-body-limit";
import { config } from "./proxy";

const ID = "00000000-0000-4000-8000-0000000000aa";
const CHECK = `/api/org/gaa/tenancies/${ID}/check-save`;
const FINISH = "/api/org/gaa/inspections/ins_0123456789abcdef/finish";
const VEHICLE = `/api/org/gaa/vehicles/${ID}/check`;
const TEMPLATE = "/api/org/gaa/tenancies/register/list";
const CONDITIONS = "/api/org/gaa/passes/conditions";

async function route(request: Request) {
  const { pathname } = new URL(request.url);
  if (pathname === CHECK) {
    return savePost(request, {
      params: Promise.resolve({ id: ID, org: "gaa", step: "check-save" }),
    });
  }
  if (pathname === FINISH) {
    return finishPost(request, {
      params: Promise.resolve({ id: "ins_0123456789abcdef", org: "gaa" }),
    });
  }
  if (pathname === VEHICLE) {
    return vehiclePost(request, {
      params: Promise.resolve({ id: ID, org: "gaa", step: "check" }),
    });
  }
  if (pathname === TEMPLATE) {
    return listPost(request, {
      params: Promise.resolve({ org: "gaa", step: "list" }),
    });
  }
  if (pathname === CONDITIONS) {
    return conditionsPost(request, { params: Promise.resolve({ org: "gaa" }) });
  }
  await request.text();
  return Response.json({ reached: true });
}

function post(path: string, fields: Record<string, string>, json: boolean) {
  const request = new Request(`https://ops.test${path}`, {
    body: json ? JSON.stringify(fields) : new URLSearchParams(fields),
    headers: {
      ...(json ? { "content-type": "application/json" } : {}),
      cookie: "ops_session=x",
      host: "ops.test",
      origin: "https://ops.test",
      "x-forwarded-proto": "https",
    },
    method: "POST",
  });
  return withRequestBodyLimit(
    route,
    (mayBeLarge(request) ? largeFormBodyLimit(request) : undefined) ??
      PROXY_BODY_LIMIT_BYTES
  )(request, {}, {});
}

it.each([true, false])(
  "saves all 200 hand-over rows (JSON: %s)",
  async (json) => {
    const fields = { check_id: ID, revision: "0", writer: "u-me" };
    const rows = Array.from({ length: 200 }, (_, row) => ({
      area: "界".repeat(120),
      condition: "界".repeat(120),
      item: `${"界".repeat(157)}${String(row).padStart(3, "0")}`,
      note: "界".repeat(500),
    }));
    rows.forEach((line, row) => {
      for (const [name, value] of Object.entries(line)) {
        Object.assign(fields, { [`${name}.${row}`]: value });
      }
    });
    expect((await post(CHECK, fields, json)).status).toBe(json ? 201 : 303);
    expect(save).toHaveBeenLastCalledWith("tok", "gaa", ID, {
      check_id: ID,
      lines: rows,
      revision: 0,
    });
  }
);

it.each([true, false])(
  "saves all vehicle check remarks and the note at full length (JSON: %s)",
  async (json) => {
    const points = [
      "tyres",
      "brakes",
      "lights",
      "body",
      "papers",
      "steering",
      "mirrors",
      "horn",
      "leaks",
      "fuel",
      "windscreen",
      "belts",
      "beacon",
      "extinguisher",
      "first_aid",
    ];
    const note = "界".repeat(2000);
    const fields: Record<string, string> = {
      list_version: "1",
      note,
      odometer_corrected: "on",
      odometer_km: "999999999",
      release_id: ID,
      request: ID,
      writer: "u-me",
    };
    for (const key of points) {
      fields[`answer.${key}`] = "fault";
      fields[`remark.${key}`] = note;
      fields[`label.${key}`] = key;
    }
    expect((await post(VEHICLE, fields, json)).status).toBe(json ? 201 : 303);
    expect(saved.submitCheck).toHaveBeenLastCalledWith("tok", "gaa", ID, {
      answers: points.map((key) => ({ answer: "fault", key, remark: note })),
      list_version: 1,
      note,
      odometer_corrected: true,
      odometer_km: 999_999_999,
      release_id: ID,
      request: ID,
    });
  }
);

it.each([true, false])(
  "saves all 200 checklist template items at full length (JSON: %s)",
  async (json) => {
    const area = "界".repeat(120);
    const lines = Array.from({ length: 200 }, (_, row) => ({
      area,
      item: `${"界".repeat(157)}${String(row).padStart(3, "0")}`,
    }));
    const fields = {
      lines: lines
        .map(({ item }) => `${area}: ${item}`)
        .join(json ? "\n" : "\r\n"),
      name: area,
      writer: "u-me",
    };
    expect((await post(TEMPLATE, fields, json)).status).toBe(json ? 201 : 303);
    expect(saved.addList).toHaveBeenLastCalledWith("tok", "gaa", "register", {
      lines,
      name: area,
    });
  }
);

it.each([true, false])(
  "saves pass conditions at full length (JSON: %s)",
  async (json) => {
    const text = "界".repeat(20_000);
    const replaces = "1";
    const fields = { replaces, text, writer: "u-me" };
    expect((await post(CONDITIONS, fields, json)).status).toBe(
      json ? 201 : 303
    );
    expect(saved.publishConditions).toHaveBeenLastCalledWith("tok", "gaa", {
      replaces,
      text,
    });
  }
);

it.each([
  [1800, true],
  [3000, false],
] as const)(
  "signs an inspection with %i saved answer keys",
  async (count, json) => {
    const keys = Array.from({ length: count }, (_, i) =>
      count === 1800
        ? `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`
        : `${"界".repeat(96)}${String(i).padStart(4, "0")}`
    );
    expect(
      (
        await post(
          FINISH,
          {
            answer_keys: JSON.stringify(keys),
            signature_name: "Example Person",
            writer: "u-me",
          },
          json
        )
      ).status
    ).toBe(json ? 201 : 303);
    expect(finish).toHaveBeenLastCalledWith(
      "tok",
      "gaa",
      "ins_0123456789abcdef",
      {
        answer_keys: keys,
        signature_name: "Example Person",
      }
    );
  }
);

it("gives the room only to a post from this site with a session cookie", () => {
  const ask = (headers: Record<string, string> = {}, method = "POST") =>
    mayBeLarge(
      new Request(`https://ops.test${FINISH}`, {
        headers: {
          cookie: "ops_session=x",
          host: "ops.test",
          origin: "https://ops.test",
          ...headers,
        },
        method,
      })
    );
  expect(ask()).toBe(true);
  expect(ask({ origin: "https://evil.test" })).toBe(false);
  expect(ask({ cookie: "a=1" })).toBe(false);
  expect(ask({}, "PUT")).toBe(false);
});

it("keeps the normal cap on a nearby route", async () => {
  const response = await post(
    FINISH.replace("/finish", "/pause"),
    {
      extra: "a".repeat(70 * 1024),
    },
    true
  );
  expect(response.status).toBe(413);
});

it("keeps the Next proxy on nearby routes and off the large posts", () => {
  for (const path of [CHECK, FINISH, VEHICLE, TEMPLATE, CONDITIONS]) {
    expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(false);
    expect(unstable_doesMiddlewareMatch({ config, url: `${path}-extra` })).toBe(
      true
    );
  }
});
