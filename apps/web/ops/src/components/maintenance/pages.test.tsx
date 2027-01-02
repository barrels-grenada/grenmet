import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { OpsApiError } from "@/lib/api";
import {
  SCHEDULE_RELOAD,
  scheduleReadSchema,
} from "@/lib/maintenance/schedule-state";
import { shortDay } from "@/lib/report-format";
import { EditAsset, NewAsset } from "./asset-form";
import { AssetDetail, Assets } from "./assets";
import { MaintenanceFrame, scheduleState } from "./parts";
import { EditSchedule, NewSchedule, NewTemplate } from "./schedule-edit";
import { Schedules } from "./schedules";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/maintenance/data", () => ({
  loadMaintenance: load,
}));
vi.mock("@/components/report-frame", async (original) => ({
  ...(await original<typeof import("@/components/report-frame")>()),
  ReportFrame: vi.fn(),
}));

const CODE = /Code/u;
const PUMP = /Pump/u;

const asset = {
  id: "asset_1",
  version: 1,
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
  version: 1,
  ended: false,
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
  expect(
    screen.getByRole("heading", { name: asset.name, level: 1 })
  ).toBeInTheDocument();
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
    templates: list(template),
    assets: list(asset),
    linked: new Map([[asset.id, asset]]),
    add: false,
    manage: false,
  });
  expect(screen.getByText(shortDay(schedule.next_due))).toHaveAttribute(
    "dateTime",
    schedule.next_due
  );
  expect(
    screen.getByText("Orders already created are listed under Work orders.")
  ).toBeInTheDocument();
  expect(screen.queryByText("Add schedule")).not.toBeInTheDocument();
  expect(screen.queryByText("Change schedule")).not.toBeInTheDocument();
});

it("only offers a usable schedule form when assets and templates exist", async () => {
  await show(NewSchedule(props), {
    active: [asset],
    templates: [],
    assetPages: 1,
    templatePages: 1,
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
    assetPages: 1,
    templatePages: 1,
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
  await show(EditSchedule(props), {
    schedule,
    edit: true,
    end: false,
    choices: {
      active: [asset],
      templates: [template],
      assetPages: 1,
      templatePages: 1,
    },
  });
  expect(
    screen.getByRole("button", { name: "Pause schedule" })
  ).toBeInTheDocument();
  cleanup();
  await show(EditSchedule(props), {
    schedule: { ...schedule, active: false },
    edit: true,
    end: false,
    choices: {
      active: [asset],
      templates: [template],
      assetPages: 1,
      templatePages: 1,
    },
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
    expect(scheduleState(schedule, true)).toBe("Next order due today");
    vi.setSystemTime(new Date("2027-01-03T04:00:00Z"));
    expect(scheduleState(schedule, true)).toBe("Next order overdue");
    expect(scheduleState(schedule)).toBe("Next order overdue");
    expect(scheduleState({ ...schedule, next_due: "2027-01-04" })).toBe(
      "Next order due later"
    );
    expect(scheduleState({ ...schedule, ended: true, active: false })).toBe(
      "Ended"
    );
    expect(scheduleState(schedule, false)).toBe("Asset retired");
    expect(scheduleState({ ...schedule, active: false }, true)).toBe("Paused");
  } finally {
    vi.useRealTimers();
  }
});

async function readPage(
  page: Promise<ReactElement>,
  permissions: string[],
  reader: object
) {
  const element = await page;
  const frame = MaintenanceFrame(
    element.props as ComponentProps<typeof MaintenanceFrame>
  );
  load.mockImplementation((_token, _org, keys: string[], read) => {
    const has = (key: string) => permissions.includes(key);
    if (!keys.every(has)) throw new OpsApiError(403);
    return read(reader, has);
  });
  return { data: await frame.props.load("test"), view: frame.props.children };
}

it.each([
  { edit: false, end: false },
  { edit: true, end: false },
  { edit: false, end: true },
  { edit: true, end: true },
])(
  "opens and checks schedule controls when update=$edit and end=$end",
  async ({ edit, end }) => {
    const keys = [
      "schedules.read",
      ...(edit ? ["schedules.update"] : []),
      ...(end ? ["schedules.end"] : []),
    ];
    const reader = { schedule: vi.fn().mockResolvedValue(schedule) };
    const read = readPage(EditSchedule(props), keys, reader);
    if (!(edit || end)) {
      await expect(read).rejects.toMatchObject({ status: 403 });
      expect(reader.schedule).not.toHaveBeenCalled();
      return;
    }
    const { data, view } = await read;
    render(view(data));
    expect(
      Boolean(screen.queryByRole("button", { name: "Save schedule" }))
    ).toBe(edit);
    expect(
      Boolean(screen.queryByRole("button", { name: "Pause schedule" }))
    ).toBe(edit);
    expect(Boolean(screen.queryByRole("link", { name: "End schedule" }))).toBe(
      end
    );
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    if (end) {
      expect(
        screen.getByRole("link", { name: "End schedule" })
      ).toHaveAttribute("href", "/example/schedules/asset_1/edit?confirm=end");
      cleanup();
      const confirmation = await readPage(
        EditSchedule({
          ...props,
          searchParams: Promise.resolve({ confirm: "end" }),
        }),
        keys,
        reader
      );
      render(confirmation.view(confirmation.data));
      expect(screen.getByRole("checkbox")).toBeRequired();
      expect(
        screen.queryByRole("button", { name: "Save schedule" })
      ).not.toBeInTheDocument();
    } else {
      await expect(
        readPage(
          EditSchedule({
            ...props,
            searchParams: Promise.resolve({ confirm: "end" }),
          }),
          keys,
          reader
        )
      ).rejects.toMatchObject({ status: 403 });
    }
  }
);

it("propagates a read failure for an asset deliberately selected by the link", async () => {
  const reader = {
    assets: vi.fn().mockResolvedValue({ data: [], total_pages: 2 }),
    templates: vi.fn().mockResolvedValue(list(template)),
    asset: vi.fn().mockRejectedValue(new OpsApiError(503)),
  };
  await expect(
    readPage(
      NewSchedule({
        ...props,
        searchParams: Promise.resolve({ asset: asset.id }),
      }),
      ["assets.read", "templates.read", "schedules.read", "schedules.create"],
      reader
    )
  ).rejects.toMatchObject({ status: 503 });
  expect(reader.asset).toHaveBeenCalledWith(asset.id);
});

it.each([true, false])(
  "names an ended schedule with template access=%s",
  async (canRead) => {
    const reader = {
      schedule: vi
        .fn()
        .mockResolvedValue({ ...schedule, active: false, ended: true }),
      templates: vi.fn().mockResolvedValue(list(template)),
    };
    const { data, view } = await readPage(
      EditSchedule(props),
      [
        "schedules.read",
        "schedules.update",
        ...(canRead ? ["templates.read"] : []),
      ],
      reader
    );
    render(view(data));

    expect(reader.templates).toHaveBeenCalledTimes(canRead ? 1 : 0);
    expect(
      screen.getByText(canRead ? template.title : "Template name unavailable")
    ).toBeInTheDocument();
    expect(screen.getByText("Ended")).toBeInTheDocument();
    expect(
      screen.getByText("Next due when it ended", { exact: false })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save schedule" })).toBeNull();
  }
);

it("shows the asset state as unknown when its lookup fails", async () => {
  const reader = {
    schedules: vi.fn().mockResolvedValue(list(schedule)),
    assets: vi
      .fn()
      .mockResolvedValue({ data: [], count: 1001, total_pages: 2 }),
    asset: vi.fn().mockRejectedValue(new OpsApiError(503)),
  };
  const { data, view } = await readPage(
    Schedules(props),
    ["schedules.read", "assets.read"],
    reader
  );
  render(view(data));
  expect(reader.asset).toHaveBeenCalledWith(asset.id);
  expect(screen.getByText("Asset state unknown")).toBeInTheDocument();
  expect(screen.queryByText("No asset")).not.toBeInTheDocument();
});

it.each(["version", "ended"] as const)(
  "does not present the schedule as running without %s",
  async (field) => {
    const record = scheduleReadSchema.parse({
      ...schedule,
      [field]: undefined,
    });
    await show(EditSchedule(props), {
      schedule: record,
      edit: true,
      end: true,
    });
    expect(screen.getByText(SCHEDULE_RELOAD)).toBeInTheDocument();
    expect(screen.queryByText("Next order overdue")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Pause schedule" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "End schedule" })
    ).not.toBeInTheDocument();
    cleanup();
    await show(Schedules(props), {
      list: list(record),
      linked: new Map(),
      manage: true,
    });
    expect(screen.getByText(SCHEDULE_RELOAD)).toBeInTheDocument();
    expect(
      screen.queryByText(shortDay(schedule.next_due))
    ).not.toBeInTheDocument();
  }
);

it("distinguishes the next order from orders already late on the asset", async () => {
  const due_at = "2000-01-01T00:00:00Z";
  await show(AssetDetail(props), {
    asset,
    orders: {
      count: 2,
      data: [
        {
          id: "open",
          title: "Open pump check",
          number: "W-1",
          status: "open",
          due_at,
        },
        {
          id: "done",
          title: "Finished pump check",
          number: "W-2",
          status: "done",
          due_at,
        },
      ],
    },
    schedules: list({ ...schedule, next_due: "9900-01-01" }),
  });
  expect(screen.getByText("Next order due later")).toBeInTheDocument();
  expect(
    screen.getByText("Orders already created are listed under Work orders.")
  ).toBeInTheDocument();
  expect(screen.getByText("Late").closest("li")).toHaveTextContent(
    "Open pump check"
  );
  expect(screen.getAllByText("Late")).toHaveLength(1);
});

it.each([true, false])(
  "avoids an empty work history when orders cannot be read (permission=%s)",
  async (allowed) => {
    const orders = vi.fn().mockRejectedValue(new OpsApiError(503));
    const { data, view } = await readPage(
      AssetDetail(props),
      ["assets.read", "schedules.read", ...(allowed ? ["orders.read"] : [])],
      {
        asset: vi.fn().mockResolvedValue(asset),
        schedules: vi
          .fn()
          .mockResolvedValue(list({ ...schedule, next_due: "9900-01-01" })),
        orders,
      }
    );
    render(view(data));
    expect(orders).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(screen.getByText("Next order due later")).toBeInTheDocument();
    expect(
      screen.getByText(
        allowed
          ? "Could not read the work orders."
          : "You do not have access to work orders."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("No work orders on this page.")).toBeNull();
  }
);

it("shows the retired asset in the schedule list and change form", async () => {
  const retired = { ...asset, in_service: false };
  const { data, view } = await readPage(
    Schedules(props),
    ["schedules.read", "assets.read"],
    {
      schedules: vi.fn().mockResolvedValue(list(schedule)),
      assets: vi.fn().mockResolvedValue(list(retired)),
    }
  );
  render(view(data));
  expect(screen.getByText("Pump (Retired)")).toBeInTheDocument();
  expect(screen.getByText("Asset retired")).toBeInTheDocument();
  cleanup();
  const detail = await readPage(
    EditSchedule(props),
    ["schedules.read", "schedules.update", "assets.read", "templates.read"],
    {
      schedule: vi.fn().mockResolvedValue(schedule),
      assets: vi.fn().mockResolvedValue(list(retired)),
      templates: vi.fn().mockResolvedValue(list(template)),
    }
  );
  render(detail.view(detail.data));
  expect(
    screen.getByText("Pump (Retired)", { selector: "p" })
  ).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Pump (Retired)" })).toHaveValue(
    asset.id
  );
  expect(screen.getByText("Asset retired")).toBeInTheDocument();
  expect(
    screen.getByText("No new orders are made for a retired asset.")
  ).toBeInTheDocument();
});

it("distinguishes missing names and a paginated schedule list from empty records", async () => {
  await show(Schedules(props), {
    list: list(schedule),
    linked: new Map(),
  });
  expect(screen.getByText("Template name unavailable")).toBeInTheDocument();
  expect(screen.getByText("Asset state unknown")).toBeInTheDocument();
  expect(screen.getByText(schedule.place)).toBeInTheDocument();
  cleanup();
  await show(
    AssetDetail({
      ...props,
      searchParams: Promise.resolve({ schedulePage: "2" }),
    }),
    { asset, schedules: { data: [], count: 1 } }
  );
  expect(
    screen.getByText("No maintenance schedules on this page.")
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Work orders" })
  ).not.toBeInTheDocument();
});
