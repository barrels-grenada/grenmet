import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: { OPS_APP_URL: undefined as string | undefined },
  on: vi.fn(),
  returnTo: "/bus",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: mocks.env }));
vi.mock("@/lib/switched-on", () => ({ switchedOn: mocks.on }));
vi.mock("next/headers", () => ({
  headers: () =>
    Promise.resolve(new Headers({ "x-return-to": mocks.returnTo })),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

import {
  forwardMovedService,
  movedServiceAddress,
  SERVICES_SWITCH,
  servicesMoved,
} from "./services-moved";

const OPS = "https://ops.test";

beforeEach(() => {
  mocks.env.OPS_APP_URL = OPS;
  mocks.on.mockResolvedValue(new Set([SERVICES_SWITCH]));
});

describe("where an old address goes", () => {
  it.each([
    ["/bus", "/bus"],
    ["/bus/runs/2026-12-30/4?day=x", "/bus/runs/2026-12-30/4?day=x"],
    ["/janitor/areas/7?shift=2", "/janitor/areas/7?shift=2"],
    ["/salesbus", "/stores"],
    ["/salesbus/settlements?status=a%26b", "/stores/settlements?status=a%26b"],
  ])("%s goes to %s", (from, to) => {
    expect(movedServiceAddress(from, OPS)).toBe(`${OPS}${to}`);
  });

  it.each(["/", "/business", "/eregister", "/janitors", null])(
    "%s stays",
    (from) => {
      expect(movedServiceAddress(from, OPS)).toBeNull();
    }
  );

  it.each(["//evil.example/bus", "https://evil.example/bus", "/bus/../\\evil"])(
    "never leaves for another site: %s",
    (from) => {
      const target = movedServiceAddress(from, OPS);
      expect(target === null || target.startsWith(`${OPS}/`)).toBe(true);
    }
  );
});

describe("the switch", () => {
  it("sends the page on while it is on", async () => {
    mocks.returnTo = "/salesbus/history?page=2";
    await expect(forwardMovedService()).rejects.toThrow(
      `redirect ${OPS}/stores/history?page=2`
    );
  });

  it("changes nothing while it is off", async () => {
    mocks.on.mockResolvedValue(new Set());
    await expect(servicesMoved()).resolves.toBe(false);
  });

  it("changes nothing without the address of Operations", async () => {
    mocks.env.OPS_APP_URL = undefined;
    await expect(servicesMoved()).resolves.toBe(false);
    await expect(forwardMovedService()).resolves.toBeUndefined();
  });
});
