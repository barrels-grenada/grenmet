import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ forward: vi.fn(), on: vi.fn() }));
vi.mock("@/lib/services-moved", () => ({ forwardMovedService: mocks.forward }));
vi.mock("@/lib/switched-on", () => ({ switchedOn: mocks.on }));

import BusLayout from "./bus/layout";
import JanitorLayout from "./janitor/layout";
import SalesbusLayout from "./salesbus/layout";

const LAYOUTS = [
  ["Bus", BusLayout],
  ["Janitor", JanitorLayout],
  ["SalesBus", SalesbusLayout],
] as const;

beforeEach(() => {
  mocks.forward.mockReset();
});

it.each(LAYOUTS)("%s stays while the switch is off", async (_, Layout) => {
  mocks.on.mockResolvedValue(new Set());
  await Layout({ children: null });
  expect(mocks.forward).not.toHaveBeenCalled();
});

it.each(LAYOUTS)("%s is sent on while the switch is on", async (_, Layout) => {
  mocks.on.mockResolvedValue(new Set(["ops-airport-services"]));
  await Layout({ children: null });
  expect(mocks.forward).toHaveBeenCalledOnce();
});
