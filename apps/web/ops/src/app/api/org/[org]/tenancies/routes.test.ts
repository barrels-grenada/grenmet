import { afterEach, beforeEach, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import type { Write } from "@/test/plain-post";
import { ID, keeps, request, send, stubFastApi } from "@/test/plain-post";
import { POST as tenancyStep } from "./[id]/[step]/route";
import { POST as tenancyRegister } from "./register/[step]/route";

const step = (name: string, body: Record<string, string>) =>
  send(tenancyStep, "tenancies", name, body);
const register = (name: string, body: Record<string, string>) =>
  tenancyRegister(request(`tenancies/register/${name}`, body), {
    params: Promise.resolve({ org: "gaa", step: name }),
  });
const line = {
  "area.0": "Hall",
  "condition.0": "Scratched by the door",
  "item.0": "Floor",
  "note.0": "",
  check_id: ID,
  revision: "2",
};

let writes: Write[];

beforeEach(() => {
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
  writes = stubFastApi();
});

afterEach(() => vi.unstubAllGlobals());

it("gives the conditions back when somebody else saved the check first", async () => {
  const response = await step("check-save", line);
  expect(response.status).toBe(409);
  await keeps(
    response,
    `/gaa/tenancies/${ID}/check`,
    "Scratched by the door",
    "The card is out."
  );
  expect(writes).toEqual([
    {
      body: {
        lines: [
          {
            area: "Hall",
            condition: "Scratched by the door",
            item: "Floor",
            note: null,
          },
        ],
        revision: 2,
      },
      call: `PUT /tenancies/org/handovers/${ID}`,
    },
  ]);
});

it("leads each register form back to its page and keeps the words", async () => {
  const unit = await register("unit-new", { name: "Corner kiosk" });
  expect(unit.status).toBe(422);
  await keeps(unit, "/gaa/tenancies/units", "Corner kiosk");
  const list = await register("list", {
    lines: "Hall: Door\nHall: Door",
    name: "Kiosks",
  });
  expect(list.status).toBe(422);
  await keeps(list, "/gaa/tenancies/lists", "Kiosks", "there twice");
  expect(writes).toEqual([]);
});

it("takes a refused contact edit back to the company", async () => {
  const form = {
    "name.0": "Test Contact",
    "role.0": "Director",
    revision: "2",
  };
  const response = await register("contacts", { ...form, record: ID });
  expect(response.status).toBe(409);
  await keeps(response, `/gaa/tenancies/companies/${ID}`, "Test Contact");
  expect(writes).toHaveLength(1);
  const invalid = await register("contacts", {
    ...form,
    record: "../../units",
  });
  expect(invalid.status).toBe(422);
  await keeps(invalid, "/gaa/tenancies/companies");
  expect(writes).toHaveLength(1);
});

it("knows no other step, and asks a signed-out person to sign in", async () => {
  expect((await step("delete", {})).status).toBe(404);
  expect((await register("delete", {})).status).toBe(404);
  getSession.mockResolvedValue(null);
  const response = await step("start", {});
  expect(response.status).toBe(303);
  expect(writes).toEqual([]);
});
