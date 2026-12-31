import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ on: vi.fn(), options: vi.fn() }));
vi.mock("@/lib/tickets/switch", () => ({ ticketsOn: mocks.on }));
vi.mock("@/lib/tickets/api", () => ({ getOptions: mocks.options }));

import { OpsApiError } from "@/lib/api";
import { ticketLists } from "./menu";

beforeEach(() => {
  mocks.on.mockResolvedValue(true);
  mocks.options.mockReset();
});

it("asks nothing while tickets are off", async () => {
  mocks.on.mockResolvedValue(false);
  expect(await ticketLists("tok")).toBeNull();
  expect(mocks.options).not.toHaveBeenCalled();
});

it("names the lists of the person's teams", async () => {
  mocks.options.mockResolvedValue({ kinds: [], teams: [{ kind: "other" }] });
  expect(await ticketLists("tok")).toEqual(new Set(["other"]));
});

it.each([403, 503])("has no tickets after a %i", async (status) => {
  mocks.options.mockRejectedValue(new OpsApiError(status));
  expect(await ticketLists("tok")).toBeNull();
});
