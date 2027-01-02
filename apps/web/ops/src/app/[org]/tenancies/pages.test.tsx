import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const END_DATE = /^End date/u;
const loads = vi.hoisted(() => ({
  loadChecks: vi.fn(),
  loadDraft: vi.fn(),
  loadLists: vi.fn(),
  loadTenancies: vi.fn(),
  loadTenancy: vi.fn(),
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
vi.mock("@/lib/tenancies/data", () => loads);

import { ReportFrame } from "@/components/report-frame";
import { dropAllWords } from "@/lib/kept-words";
import ChecksPage from "./[id]/check/page";
import TenancyPage from "./[id]/page";
import ListsPage from "./lists/page";
import DraftPage from "./new/page";
import TenanciesPage from "./page";

const SOURCE = /^From the tenancy that ends on/u;
const CONDITIONS = /conditions/u;
const WAITS = /waits for another colleague/u;
const STAYS = /stays without a confirmation/u;
const STILL_OUT = /entries are still out/u;

async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}
const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});
const params = Promise.resolve({ id: "l-1", org: "gaa" });
const none = Promise.resolve({});
const can = (...keys: string[]) =>
  new Set(keys.map((key) => `tenancies.${key}`));
const lease = {
  company_name: "Example Foods",
  end_date: "2027-06-01",
  end_reason: null,
  ended_on: null,
  id: "l-1",
  notice_days: 30,
  start_date: "2026-06-01",
  status: "active",
  tenant_id: "c-1",
  unit_code: "K1",
  unit_id: "n-1",
  unit_name: "Kiosk",
};
const check = (extra: object = {}) => ({
  confirmed_at: null,
  confirmed_by: null,
  id: "h-1",
  kind: "move-out",
  lines: [
    {
      area: "Hall",
      changed: null,
      condition: null,
      item: "Door",
      note: null,
      previous_condition: "Good",
      previous_note: "New paint",
    },
  ],
  officer: null,
  recorded_by: "u-other",
  recorded_by_name: "Ada Example",
  representative: null,
  revision: 2,
  template_id: "t-1",
  tenancy_id: "l-1",
  ...extra,
});
const sent = (name: string) =>
  Object.fromEntries(
    new FormData(
      screen.getByRole("button", { name }).closest("form") ?? undefined
    )
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-12-24T16:00:00Z");
});
afterEach(() => {
  cleanup();
  dropAllWords();
  vi.useRealTimers();
});

it("uses the muted foreground token for the checklist example", async () => {
  loads.loadLists.mockResolvedValue(
    ok({ can: can("templates.create"), lists: [] })
  );
  await show(ListsPage({ params, searchParams: none }));
  const lines = screen.getByPlaceholderText("Entrance: Door\nEntrance: Lock", {
    normalizer: (text) => text,
  });
  expect(lines).toHaveValue("");
  expect(lines).toHaveClass("placeholder:text-muted-foreground");
});

describe("a hand-over check", () => {
  const all = can("handovers.update", "handovers.confirm");
  const reading = Promise.resolve({ confirm: "h-1" });
  const open = (item: object, of: object = lease, rights = all) =>
    loads.loadChecks.mockResolvedValue(
      ok({
        can: rights,
        checks: [item],
        lease: of,
        lists: [],
        me: { can: [], name: "Fay Example", user_id: "u-me" },
        people: ["Pat One"],
      })
    );

  it("shows the condition at the move-in beside the field, never in it", async () => {
    open(check());
    await show(ChecksPage({ params, searchParams: none }));
    expect(screen.getByText("At the move-in: Good. New paint")).toBeVisible();
    expect(sent("Save the conditions")).toMatchObject({
      "area.0": "Hall",
      "condition.0": "",
      "item.0": "Door",
      "note.0": "",
      revision: "2",
    });
  });

  it("fills in the officer from the account, and not the other side", async () => {
    open(check());
    await show(ChecksPage({ params, searchParams: reading }));
    expect(screen.getByText("From your account.")).toBeVisible();
    expect(sent("Confirm the check")).toMatchObject({
      officer: "Fay Example",
      representative: "",
      revision: "2",
    });
  });

  it("confirms only what is saved: the fields and the button are never together", async () => {
    const [saved] = check().lines;
    open(check({ lines: [{ ...saved, condition: "Worn" }] }));
    await show(ChecksPage({ params, searchParams: none }));
    expect(screen.getByLabelText("Condition")).toHaveValue("Worn");
    expect(
      screen.queryByRole("button", { name: "Confirm the check" })
    ).toBeNull();
    expect(
      screen.getByRole("link", {
        name: "Read the saved conditions and confirm",
      })
    ).toHaveAttribute("href", "/gaa/tenancies/l-1/check?confirm=h-1");
    cleanup();
    await show(ChecksPage({ params, searchParams: reading }));
    expect(screen.queryByLabelText("Condition")).toBeNull();
    expect(screen.getByText("Worn")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Change the conditions" })
    ).toHaveAttribute("href", "/gaa/tenancies/l-1/check");
  });

  it("is read and confirmed at once by who may not change it", async () => {
    open(check(), lease, can("handovers.confirm"));
    await show(ChecksPage({ params, searchParams: none }));
    expect(
      screen.getByRole("button", { name: "Confirm the check" })
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: CONDITIONS })).toBeNull();
  });

  it("is not confirmed by who recorded it, nor before anything is recorded", async () => {
    for (const extra of [
      { recorded_by: "u-me" },
      { recorded_by: null, revision: 0 },
    ]) {
      open(check(extra));
      await show(ChecksPage({ params, searchParams: reading }));
      expect(
        screen.queryByRole("button", { name: "Confirm the check" })
      ).toBeNull();
      cleanup();
    }
  });

  it("does not wait for a colleague after the tenancy ended", async () => {
    open(check());
    await show(ChecksPage({ params, searchParams: none }));
    expect(screen.getByText(WAITS)).toBeVisible();
    cleanup();
    open(check(), { ...lease, status: "ended" });
    await show(ChecksPage({ params, searchParams: none }));
    expect(screen.queryByText(WAITS)).toBeNull();
    expect(screen.getByText(STAYS)).toBeVisible();
  });
});

describe("one tenancy", () => {
  const item = {
    description: "Front door",
    id: "i-1",
    issued_at: "2026-06-01T12:00:00Z",
    issued_to: "Pat One",
    kind: "key",
    lost_at: null,
    lost_reason: null,
    number: "K-1",
    quantity: 1,
    returned_at: null,
    tenancy_id: "l-1",
  };
  const open = (extra: object) =>
    loads.loadTenancy.mockResolvedValue(
      ok({
        can: can(),
        checks: null,
        documents: null,
        items: null,
        lease,
        outstanding: null,
        people: [],
        ...extra,
      })
    );

  it("shows only the parts and steps of the role", async () => {
    open({});
    await show(TenancyPage({ params, searchParams: none }));
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByText("Documents")).toBeNull();
    expect(screen.queryByText("Keys and equipment")).toBeNull();
  });

  it("asks for a reason to end it while a key is out", async () => {
    const ending = { ...lease, status: "ending" };
    const back = { ...item, returned_at: "2026-12-01T12:00:00Z" };
    const lost = {
      ...item,
      id: "i-2",
      lost_at: "2026-12-01T12:00:00Z",
      number: "K-2",
    };
    const items = { count: 1500, data: [back, lost], page: 2, size: 100 };
    open({
      can: can("leases.end", "items.return"),
      items,
      lease: ending,
      outstanding: { count: 101, data: [item], page: 1, size: 100 },
    });
    await show(
      TenancyPage({ params, searchParams: Promise.resolve({ history: "2" }) })
    );
    expect(loads.loadTenancy).toHaveBeenCalledWith("tok", "gaa", "l-1", 2, 1);
    expect(screen.getByText(STILL_OUT)).toHaveTextContent("101 entries");
    expect(screen.getByLabelText("Reason")).toBeRequired();
    expect(
      screen.getByRole("button", { name: "It is back: Key K-1" })
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "It was found and is back: Key K-2" })
    ).toBeVisible();
    const next = screen.getAllByRole("link", { name: "Next" });
    expect(next[0]).toHaveAttribute(
      "href",
      "/gaa/tenancies/l-1?history=2&outstanding=2#items"
    );
    expect(next[1]).toHaveAttribute(
      "href",
      "/gaa/tenancies/l-1?history=3&outstanding=1#item-history"
    );
    cleanup();
    open({
      can: can("leases.end"),
      items,
      lease: ending,
      outstanding: { count: 0, data: [], page: 1, size: 100 },
    });
    await show(TenancyPage({ params, searchParams: none }));
    expect(screen.getByLabelText("Reason (optional)")).not.toBeRequired();
  });

  it("warns without insurance", async () => {
    open({ can: can("documents.read"), documents: [] });
    await show(TenancyPage({ params, searchParams: none }));
    expect(screen.getByText("No insurance is recorded.")).toBeVisible();
  });
});

it("starts the next draft where the present tenancy ends, and says so", async () => {
  loads.loadDraft.mockResolvedValue(
    ok({
      before: lease,
      can: can("leases.create"),
      companies: [{ active: true, company_name: "Example Foods", id: "c-1" }],
      units: [],
    })
  );
  const searchParams = Promise.resolve({ after: "l-1" });
  await show(DraftPage({ params, searchParams }));
  expect(sent("Save the draft")).toMatchObject({
    end_date: "",
    notice_days: "30",
    request: expect.any(String),
    start_date: "2027-06-01",
    tenant_id: "c-1",
    unit_id: "",
  });
  expect(screen.getAllByText(SOURCE)).toHaveLength(3);
  expect(
    screen.getByText("The unit of the tenancy before is not in use.")
  ).toBeVisible();
});

it("asks for the chosen list, and for everything when the choice is unknown", async () => {
  const page = { count: 0, data: [], page: 1, size: 100 };
  loads.loadTenancies.mockResolvedValue(ok({ can: can("leases.read"), page }));
  for (const [asked, filter] of [
    ["uninsured", { q: "K1", uninsured: true }],
    ["constructor", { q: "K1" }],
  ] as const) {
    const searchParams = Promise.resolve({ q: " K1 ", show: asked });
    await show(TenanciesPage({ params, searchParams }));
    expect(loads.loadTenancies).toHaveBeenLastCalledWith("tok", "gaa", filter);
  }
});

it("lets somebody who only drafts go on without the list", async () => {
  loads.loadTenancies.mockResolvedValue(
    ok({ can: can("leases.create"), page: null })
  );
  await show(TenanciesPage({ params, searchParams: none }));
  expect(screen.getByRole("link", { name: "Draft a tenancy" })).toBeVisible();
  expect(screen.queryByText("All tenancies")).toBeNull();
});

it("marks a near end and a missing insurance in the list", async () => {
  const days = (count: number) =>
    new Date(Date.now() + count * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
  const listed = async (extra: object) => {
    cleanup();
    const data = [{ ...lease, ...extra }];
    loads.loadTenancies.mockResolvedValue(
      ok({ can: can("leases.read"), page: { count: 1, data } })
    );
    await show(TenanciesPage({ params, searchParams: none }));
    return screen
      .getAllByRole("listitem")
      .map((row) => row.textContent)
      .join();
  };
  const soon = await listed({ end_date: days(20), insured: false });
  expect(soon).toContain("It ends within 60 days.");
  expect(soon).toContain("No valid insurance.");
  const late = await listed({ end_date: days(200), insured: true });
  expect(late).not.toContain("within 60 days");
  expect(late).not.toContain("insurance");
  const ended = { end_date: days(20), insured: false, status: "ended" };
  expect(await listed(ended)).not.toContain("insurance");
});

it("keeps a tenancy draft with the tenancy it starts from", async () => {
  const open = async (id: string) => {
    loads.loadDraft.mockResolvedValue(
      ok({
        before: { ...lease, id },
        can: can("leases.create"),
        companies: [],
        units: [],
      })
    );
    await show(
      DraftPage({ params, searchParams: Promise.resolve({ after: id }) })
    );
    return screen.getByLabelText(END_DATE);
  };
  fireEvent.input(await open("l-1"), { target: { value: "2028-01-01" } });
  cleanup();
  expect(await open("l-2")).toHaveValue("");
  cleanup();
  expect(await open("l-1")).toHaveValue("2028-01-01");
});

it("keeps a check list draft with the list it starts from", async () => {
  loads.loadLists.mockResolvedValue(
    ok({
      can: can("templates.create"),
      lists: ["t-1", "t-2"].map((id) => ({ id, name: id, lines: [] })),
    })
  );
  const open = async (id: string) => {
    await show(
      ListsPage({ params, searchParams: Promise.resolve({ from: id }) })
    );
    return screen.getByLabelText("Name of the list");
  };
  fireEvent.input(await open("t-1"), { target: { value: "Doors" } });
  cleanup();
  expect(await open("t-2")).toHaveValue("");
  cleanup();
  expect(await open("t-1")).toHaveValue("Doors");
});
