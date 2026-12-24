import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadCheckForm: vi.fn(),
  loadVehicle: vi.fn(),
  loadVehicles: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({
      accessToken: "tok",
      email: "a@example.com",
      userId: "u-me",
    }),
}));
vi.mock("@/lib/fleet/data", () => ({ ...loads, VEHICLE_CONFLICT: "" }));

import { ReportFrame } from "@/components/report-frame";
import VehicleCheckPage from "./[id]/check/page";
import VehiclePage from "./[id]/page";
import VehiclesPage from "./page";

const AT = "2026-12-24T11:10:00Z";
const CHECK = /^Check: Truck 2/u;
const BY = /by Ada Example/u;
const LICENCE = /The licence ended/u;
const LAST_ODOMETER = /24 Dec 2026, 07:10 it showed 45210 km/u;
const LAST_FAULT = /^Fault at the check of .*: Grinding$/u;
const STILL_OPEN = /Still open: 1/u;
const RELEASE = "Release the vehicle";

async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  return render(
    await ReportFrame(element.props as Parameters<typeof ReportFrame>[0])
  );
}
const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});
const params = Promise.resolve({ id: "v-1", org: "gaa" });

const vehicle = (extra: object = {}) => ({
  asset_code: null,
  block_id: null,
  blocked_at: null,
  blocked_reason: null,
  checked_at: null,
  drive: "check_first",
  home_place: "Fire station",
  id: "v-1",
  insurance_until: null,
  kind: "truck",
  licence_until: "2027-03-01",
  name: "Crew truck",
  number: "Truck 2",
  reasons: ["not_checked_today"],
  registration: null,
  release_id: null,
  result: null,
  service_due_on: null,
  service_overdue: false,
  status: "in_service",
  ...extra,
});
const DRIVER = [
  "fleet.vehicles.read",
  "fleet.vehicles.check",
  "fleet.defects.report",
];
const list = {
  points: [
    { key: "brakes", label: "Brakes", may_not_apply: false, safety: true },
    { key: "beacon", label: "Beacon", may_not_apply: true, safety: false },
  ],
  version: 1,
};
const check = {
  answers: [
    { answer: "fault", key: "brakes", remark: "Grinding" },
    { answer: "ok", key: "beacon", remark: null },
  ],
  checked_by_name: "Ada Example",
  effective_at: AT,
  id: "c-1",
  note: null,
  odometer_km: 45_210,
  result: "failed",
};
const blocked = vehicle({
  block_id: "b-1",
  blocked_at: AT,
  blocked_reason: "Safety defect",
  drive: "no",
  reasons: ["blocked", "not_checked_today"],
  status: "blocked",
});
const one = (extra: object) =>
  ok({
    can: new Set(DRIVER),
    checks: [],
    events: [],
    faults: null,
    list,
    vehicle: vehicle(),
    ...extra,
  });

afterEach(cleanup);

describe("the vehicles", () => {
  const vehicles = [
    vehicle({
      drive: "no",
      id: "v-3",
      number: "Car 9",
      reasons: ["licence_ended", "not_checked_today"],
    }),
    vehicle({
      checked_at: AT,
      checked_by_name: "Ada Example",
      drive: "yes",
      id: "v-2",
      number: "Car 1",
      reasons: [],
      result: "passed",
    }),
    vehicle(),
  ];

  it("puts those to check first and says why one may not be driven", async () => {
    loads.loadVehicles.mockResolvedValue(
      ok({ can: new Set(DRIVER), count: 3, vehicles })
    );
    await show(VehiclesPage({ params, searchParams: Promise.resolve({}) }));
    const [first, ready, not] = screen.getAllByRole("region");
    expect(
      within(first as HTMLElement).getByRole("link", { name: CHECK })
    ).toHaveAttribute("href", "/gaa/vehicles/v-1/check");
    expect(within(ready as HTMLElement).getByText(BY)).toBeVisible();
    expect(within(not as HTMLElement).getByText(LICENCE)).toBeVisible();
  });

  it("offers no check to a person who may only look", async () => {
    loads.loadVehicles.mockResolvedValue(
      ok({ can: new Set(["fleet.vehicles.read"]), count: 3, vehicles })
    );
    await show(
      VehiclesPage({ params, searchParams: Promise.resolve({ q: " car " }) })
    );
    expect(loads.loadVehicles).toHaveBeenLastCalledWith("tok", "gaa", "car");
    expect(screen.queryByRole("link", { name: CHECK })).toBeNull();
  });
});

describe("the check", () => {
  it("chooses nothing beforehand and shows what the last check found", async () => {
    loads.loadCheckForm.mockResolvedValue(one({ checks: [check] }));
    await show(VehicleCheckPage({ params }));
    const answers = screen.getAllByRole("radio");
    expect(answers).toHaveLength(5);
    for (const answer of answers) {
      expect(answer).not.toBeChecked();
      expect(answer).toBeRequired();
    }
    expect(screen.getByText(LAST_FAULT)).toBeVisible();
    expect(screen.getByText(LAST_ODOMETER)).toBeVisible();
    expect(screen.getByLabelText("Odometer in km (optional)")).toHaveValue("");
  });
});

describe("one vehicle", () => {
  it("gives a driver a check and a fault form, and claims nothing about faults", async () => {
    loads.loadVehicle.mockResolvedValue(one({}));
    await show(VehiclePage({ params }));
    expect(screen.getByRole("link", { name: "Check it now" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Open faults" })).toBeNull();
    expect(screen.queryByText("Block the vehicle")).toBeNull();
  });

  it("releases only the block it shows", async () => {
    const can = new Set(["fleet.vehicles.release", "fleet.defects.read"]);
    loads.loadVehicle.mockResolvedValue(
      one({ can, faults: [], vehicle: blocked })
    );
    await show(VehiclePage({ params }));
    const form = screen.getByRole("button", { name: RELEASE }).closest("form");
    expect(new FormData(form ?? undefined).get("block_id")).toBe("b-1");
  });

  it("waits with the release while a safety fault is open", async () => {
    const can = new Set(["fleet.vehicles.release", "fleet.defects.read"]);
    const fault = {
      id: "d-1",
      note: "Grinding",
      point: "brakes",
      reported_at: AT,
      safety: true,
    };
    loads.loadVehicle.mockResolvedValue(
      one({ can, faults: [fault], vehicle: blocked })
    );
    await show(VehiclePage({ params }));
    expect(screen.queryByRole("button", { name: RELEASE })).toBeNull();
    expect(screen.getByText(STILL_OPEN)).toBeVisible();
    expect(screen.getByText("Brakes (stops the vehicle)")).toBeVisible();
  });
});
