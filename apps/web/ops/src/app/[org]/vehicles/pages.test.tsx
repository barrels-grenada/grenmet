import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadCheckForm: vi.fn(),
  loadFaults: vi.fn(),
  loadVehicle: vi.fn(),
  loadVehicleForm: vi.fn(),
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
vi.mock("@/lib/fleet/data", () => loads);

import { ReportFrame } from "@/components/report-frame";
import VehicleCheckPage from "./[id]/check/page";
import EditVehiclePage from "./[id]/edit/page";
import VehiclePage from "./[id]/page";
import VehicleFaultsPage from "./faults/page";
import NewVehiclePage from "./new/page";
import VehiclesPage from "./page";

const AT = "2026-12-24T11:10:00Z";
const CHECK = /^Check: Truck 2/u;
const BY = /by Ada Example/u;
const LICENCE = /The licence ended/u;
const LAST_ODOMETER = /24 Dec 2026, 07:10 it showed 45210 km/u;
const LAST_FAULT = /^Fault at the check of .*: Grinding$/u;
const KIND = /^Kind/u;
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
const vehicleParams = { params, searchParams: Promise.resolve({}) };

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
const FAULT = {
  id: "d-1",
  note: "Grinding",
  point: "brakes",
  point_label: "Brakes",
  reported_at: AT,
  safety: true,
  vehicle_id: "v-1",
  work_order_number: null,
  work_order_status: "refused",
};
const one = (extra: object) =>
  ok({
    can: new Set(DRIVER),
    checks: [],
    events: [],
    faults: null,
    keys: null,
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
    await show(VehiclePage(vehicleParams));
    expect(screen.getByRole("link", { name: "Check it now" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Open faults" })).toBeNull();
    expect(screen.queryByText("Block the vehicle")).toBeNull();
  });

  it("releases only the block it shows", async () => {
    const can = new Set(["fleet.vehicles.release", "fleet.defects.read"]);
    loads.loadVehicle.mockResolvedValue(
      one({
        can,
        faults: { count: 0, data: [], total_pages: 1 },
        vehicle: blocked,
      })
    );
    await show(VehiclePage(vehicleParams));
    const form = screen.getByRole("button", { name: RELEASE }).closest("form");
    expect(new FormData(form ?? undefined).get("block_id")).toBe("b-1");
  });

  it.each([
    ["open_fault", "the repair of every safety fault"],
    ["unfinished_order", "the work order of its repair"],
    ["own_repair", "You repaired this vehicle"],
  ])("says what stops the release: %s", async (release_stop, words) => {
    const can = new Set(["fleet.vehicles.release", "fleet.defects.read"]);
    const vehicle = { ...blocked, release_stop };
    loads.loadVehicle.mockResolvedValue(
      one({ can, faults: { count: 1, data: [FAULT], total_pages: 1 }, vehicle })
    );
    await show(VehiclePage(vehicleParams));
    expect(screen.queryByRole("button", { name: RELEASE })).toBeNull();
    expect(screen.getByText(words, { exact: false })).toBeVisible();
    expect(screen.getByText("Brakes (stops the vehicle)")).toBeVisible();
  });

  it("names the changed detail with the old and the new value", async () => {
    const event = {
      action: "changed",
      id: "e-1",
      new_text: "Hangar 3",
      old_text: "Hangar 2",
      recorded_at: "2026-12-24T12:00:00Z",
      text_field: "home_place",
    };
    const before = { ...event, id: "e-0", text_field: null };
    loads.loadVehicle.mockResolvedValue(one({ events: [event, before] }));
    await show(VehiclePage(vehicleParams));
    expect(
      screen.getByText("Where it belongs: from Hangar 2 to Hangar 3")
    ).toBeVisible();
  });

  it("shows the total and links to the rest of this vehicle's faults", async () => {
    loads.loadVehicle.mockResolvedValue(
      one({ faults: { count: 101, data: [FAULT], total_pages: 2 } })
    );
    const first = await show(VehiclePage(vehicleParams));
    expect(screen.getByText("101 open faults")).toBeVisible();
    expect(screen.getByRole("link", { name: "Older faults" })).toHaveAttribute(
      "href",
      "/gaa/vehicles/v-1?page=2"
    );
    first.unmount();

    await show(
      VehiclePage({ params, searchParams: Promise.resolve({ page: "2" }) })
    );
    expect(loads.loadVehicle).toHaveBeenLastCalledWith("tok", "gaa", "v-1", 2);
    expect(screen.getByRole("link", { name: "Newer faults" })).toHaveAttribute(
      "href",
      "/gaa/vehicles/v-1?page=1"
    );
    expect(screen.queryByRole("link", { name: "Older faults" })).toBeNull();
  });
});

describe("the workshop", () => {
  const can = new Set(["fleet.defects.repair", "fleet.defects.order"]);

  it("asks again only for an order that is not under way", async () => {
    const under = { ...FAULT, id: "d-2", work_order_status: "in_progress" };
    loads.loadVehicle.mockResolvedValue(
      one({ can, faults: { count: 2, data: [FAULT, under], total_pages: 1 } })
    );
    await show(VehiclePage(vehicleParams));
    const asks = screen.getAllByRole("button", {
      name: "Ask for a work order",
    });
    expect(asks).toHaveLength(1);
    const form = asks[0]?.closest("form") ?? undefined;
    expect(new FormData(form).get("fault")).toBe("d-1");
    expect(screen.getAllByText("Record the repair")).toHaveLength(2);
  });

  it("lists the vehicle that is stopped by a fault first", async () => {
    const small = {
      ...FAULT,
      id: "d-2",
      point_label: null,
      safety: false,
      vehicle_id: "v-2",
    };
    loads.loadFaults.mockResolvedValue(
      ok({
        can,
        count: 2,
        faults: [small, FAULT],
        vehicles: new Map([
          ["v-1", vehicle()],
          ["v-2", vehicle({ id: "v-2", number: "Car 1" })],
        ]),
      })
    );
    await show(VehicleFaultsPage({ params }));
    const names = screen
      .getAllByRole("region")
      .map((part) => part.getAttribute("aria-label"));
    expect(names).toEqual(["Truck 2, Crew truck", "Car 1, Crew truck"]);
  });

  it("lets a long vehicle heading shrink beside its link", async () => {
    const word = "AirportMaintenance".repeat(10);
    const name = `Truck 2, ${word}`;
    loads.loadFaults.mockResolvedValue(
      ok({
        can,
        count: 1,
        faults: [FAULT],
        vehicles: new Map([["v-1", vehicle({ name: word })]]),
      })
    );
    await show(VehicleFaultsPage({ params }));
    const row = within(screen.getByRole("region", { name }));
    expect(row.getByRole("heading", { level: 2, name })).toHaveClass("min-w-0");
    const link = row.getByRole("link", {
      name: (label) => label.endsWith(name),
    });
    expect(link).toHaveAttribute("href", "/gaa/vehicles/v-1");
  });
});

describe("the details", () => {
  const can = new Set(["fleet.vehicles.write"]);

  it("opens an empty form with no kind chosen, and offers the known places", async () => {
    loads.loadVehicleForm.mockResolvedValue(
      ok({ can, places: ["Fire station"], vehicle: null })
    );
    await show(NewVehiclePage({ params }));
    expect(screen.getByLabelText(KIND)).toHaveValue("");
    expect(document.querySelector("datalist option")).toHaveValue(
      "Fire station"
    );
  });

  it("sends beside each field what it showed", async () => {
    loads.loadVehicleForm.mockResolvedValue(
      ok({ can, places: [], vehicle: vehicle() })
    );
    await show(EditVehiclePage({ params }));
    const field = screen.getByLabelText("Licence until (optional)");
    expect(field).toHaveValue("2027-03-01");
    const form = field.closest("form") ?? undefined;
    expect(new FormData(form).get("shown.licence_until")).toBe("2027-03-01");
  });

  it("opens no form for a person who may not change it", async () => {
    loads.loadVehicleForm.mockResolvedValue(
      ok({ can: new Set(), places: [], vehicle: vehicle() })
    );
    await show(EditVehiclePage({ params }));
    expect(screen.queryByRole("button")).toBeNull();
  });
});
