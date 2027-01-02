import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AssetDetail, Assets, EditAsset, NewAsset } from "./assets";
import { MaintenanceFrame, scheduleState } from "./parts";
import { EditSchedule, NewSchedule, NewTemplate, Schedules } from "./schedules";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/maintenance/data", () => ({
  loadMaintenance: load,
  allSchedules: () => Promise.resolve([]),
}));
vi.mock("@/components/report-frame", async (original) => ({
  ...(await original<typeof import("@/components/report-frame")>()),
  ReportFrame: vi.fn(),
}));

const CODE = /Code/u;
const PUMP = /Pump/u;

const asset = {
  id: "asset_1",
  name: "Pump",
  code: "PUMP-1",
  kind: "Pump",
  place: "Workshop",
  note: "Service reading",
  in_service: true,
  created_at: "2027-01-02T00:00:00Z",
};
const schedule = {
  id: "schedule_1",
  asset_id: asset.id,
  template_id: "template_1",
  place: asset.place,
  active: true,
  every: 1,
  unit: "months" as const,
  first_due: "2027-01-01",
  next_due: "2027-01-02",
  created_at: asset.created_at,
};
const template = {
  id: "template_1",
  title: "Read pump",
  description: "",
  priority: "normal",
  category: "Maintenance",
  checks: [],
  created_at: asset.created_at,
};
const list = (item: unknown) => ({ count: 1, data: [item], total_pages: 1 });
const props = {
  params: Promise.resolve({ org: "example", id: asset.id }),
  searchParams: Promise.resolve({}),
};

async function show(page: Promise<ReactElement>, data: object | null) {
  const element = await page;
  const frame = MaintenanceFrame(
    element.props as ComponentProps<typeof MaintenanceFrame>
  );
  render(frame.props.children(data));
}

afterEach(cleanup);

it("shows the asset search and withholds adding from a reader", async () => {
  await show(Assets(props), { list: list(asset), add: false });
  expect(screen.getByRole("searchbox")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: asset.name })).toHaveAttribute(
    "href",
    "/example/assets/asset_1"
  );
  expect(screen.queryByText("Add asset")).not.toBeInTheDocument();
});

it("retains the asset details and differentiates an unavailable related read", async () => {
  await show(AssetDetail(props), {
    asset,
    orders: null,
    schedules: null,
    edit: false,
    add: false,
  });
  expect(screen.getByText(asset.note)).toBeInTheDocument();
  expect(
    screen.getByText("Could not read the work orders.")
  ).toBeInTheDocument();
  expect(
    screen.getByText("Could not read the maintenance schedules.")
  ).toBeInTheDocument();
  expect(screen.queryByText("Change asset")).not.toBeInTheDocument();
  expect(screen.queryByText("Add schedule")).not.toBeInTheDocument();
});

it("offers a code on new assets and a retirement state on existing assets", async () => {
  await show(NewAsset(props), null);
  expect(screen.getByRole("textbox", { name: CODE })).toBeRequired();
  cleanup();
  await show(EditAsset(props), asset);
  expect(screen.queryByRole("textbox", { name: CODE })).not.toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Retired" })).toHaveValue("no");
});

it("shows the next due date without write controls for a schedule reader", async () => {
  await show(Schedules(props), {
    list: list(schedule),
    templates: [template],
    assets: [asset],
    add: false,
    edit: false,
  });
  expect(screen.getByText(schedule.next_due)).toHaveAttribute(
    "dateTime",
    schedule.next_due
  );
  expect(screen.queryByText("Add schedule")).not.toBeInTheDocument();
  expect(screen.queryByText("Change schedule")).not.toBeInTheDocument();
});

it("only offers a usable schedule form when assets and templates exist", async () => {
  await show(NewSchedule(props), {
    active: [asset],
    templates: [],
    addAsset: false,
    addTemplate: true,
  });
  expect(
    screen.getByRole("link", { name: "Add template" })
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Add schedule" })
  ).not.toBeInTheDocument();
  cleanup();
  await show(NewSchedule(props), {
    active: [asset],
    templates: [template],
    addAsset: false,
    addTemplate: false,
  });
  expect(screen.getByRole("option", { name: PUMP })).toHaveValue(asset.id);
  expect(screen.getByRole("option", { name: template.title })).toHaveValue(
    template.id
  );
  expect(
    screen.getByRole("button", { name: "Add schedule" })
  ).toBeInTheDocument();
});

it("offers only the next supported state change", async () => {
  await show(EditSchedule(props), { schedule, template });
  expect(
    screen.getByRole("button", { name: "Pause schedule" })
  ).toBeInTheDocument();
  cleanup();
  await show(EditSchedule(props), {
    schedule: { ...schedule, active: false },
    template,
  });
  expect(
    screen.getByRole("button", { name: "Resume schedule" })
  ).toBeInTheDocument();
});

it("takes the title and work instructions of a template", async () => {
  await show(NewTemplate(props), null);
  expect(
    screen.getByRole("textbox", { name: "Work order title" })
  ).toBeRequired();
  expect(
    screen.getByRole("textbox", { name: "Work instructions" })
  ).toBeInTheDocument();
});

it("marks overdue only for a running schedule past the Grenada day", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2027-01-03T03:59:59Z"));
    expect(scheduleState(schedule, true)).toBe("Due today");
    vi.setSystemTime(new Date("2027-01-03T04:00:00Z"));
    expect(scheduleState(schedule, true)).toBe("Overdue");
    expect(scheduleState(schedule)).toBe(
      "Past due date · asset state unavailable"
    );
    expect(scheduleState(schedule, false)).toBe("Asset retired");
    expect(scheduleState({ ...schedule, active: false }, true)).toBe("Paused");
  } finally {
    vi.useRealTimers();
  }
});
