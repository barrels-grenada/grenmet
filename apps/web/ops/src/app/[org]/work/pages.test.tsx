import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadAllWork: vi.fn(),
  loadMyWork: vi.fn(),
  loadOrder: vi.fn(),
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
      name: "Example Person",
      email: "a@example.com",
      userId: "u-me",
    }),
}));
vi.mock("@/lib/work/data", () => ({
  ...loads,
  GIVE_CONFLICT: "",
  ORDERS_ON_PAGE: 50,
  TICK_REFUSED: "",
  WORK_CONFLICT: "",
}));

import { ReportFrame } from "@/components/report-frame";
import WorkOrderPage from "./[id]/page";
import WorkOrdersPage from "./page";

const SUPERVISOR = /A supervisor gives it to somebody/u;
const NO_LIST = /^The list of people could not be read/u;
const TAKE = /^Take it/u;
const CLOSE = /^I checked it/u;
const AGAIN = /^Try again/u;
const ACCEPTED = /^The fault behind this work was accepted/u;
const UPDATED = /: Updated$/u;
const PHOTO_WAITS = /^A photo on this page did not go out yet/u;
const OTHER = /Somebody else checks it/u;
const START = /^Start/u;
const DONE = /^Done Lamp/u;
const FINISH = "The work is finished";
const NEEDED = /^Before you can finish: Lamp works/u;
const ALL = {
  assign: false,
  close: true,
  complete: true,
  id: "u-me",
  note: true,
  pause: true,
  photo: true,
  start: true,
  tick: true,
};
const ONLY_READS = {
  ...ALL,
  close: false,
  complete: false,
  note: false,
  pause: false,
};
const READER = {
  ...ONLY_READS,
  photo: false,
  start: false,
  tick: false,
};

async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}
const ok = (data: unknown) => ({
  data,
  kind: "ok",
  organisationName: "Example Airport",
});
const params = Promise.resolve({ id: "wor_1", org: "gaa" });

const order = (extra: object = {}) => ({
  assigned_to: null,
  cancel_reason: null,
  checks: [],
  completed_at: null,
  created_at: "2026-12-24T10:00:00Z",
  description: "",
  due_at: null,
  history: [],
  id: "wor_1",
  lines: [],
  number: "WO-2026-0001",
  opening: 2,
  place: "Apron 2",
  status: "open",
  team: null,
  title: "Light out",
  version: 4,
  ...extra,
});
const check = (extra: object = {}) => ({
  done_at: null,
  id: "chk_1",
  label: "Lamp works",
  required: true,
  ...extra,
});
const list = (...data: object[]) => ({ count: data.length, data });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the list of work orders", () => {
  const open = (me: object, show?: string) => {
    loads.loadMyWork.mockResolvedValue(
      ok({
        finished: null,
        free: list(order()),
        me,
        mine: list(order({ assigned_to: "u-me", status: "assigned" })),
      })
    );
    return WorkOrdersPage({ params, searchParams: Promise.resolve({ show }) });
  };

  it("offers the asset and schedule links according to their own read permissions", async () => {
    await show(open({ ...ONLY_READS, assets: true, schedules: false }));
    expect(screen.getByRole("link", { name: "Assets" })).toHaveAttribute(
      "href",
      "/gaa/assets"
    );
    expect(
      screen.queryByRole("link", { name: "Maintenance schedules" })
    ).not.toBeInTheDocument();
  });

  it("offers the next step of each, with the version that was shown", async () => {
    await show(open(ALL));
    const mine = within(screen.getByRole("region", { name: "Yours" }));
    expect(mine.getByRole("button", { name: START })).toBeVisible();
    const free = screen.getByRole("region", { name: "Nobody has these yet" });
    const take = within(free).getByRole("button", { name: TAKE });
    const sent = new FormData(take.closest("form") ?? undefined);
    expect(sent.get("version")).toBe("4");
  });

  it("offers no step to a person without the key", async () => {
    await show(open(READER));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("asks for the page that was chosen", async () => {
    loads.loadAllWork.mockResolvedValue(
      ok({ me: ALL, orders: { count: 120, data: [order()] } })
    );
    await show(
      WorkOrdersPage({
        params,
        searchParams: Promise.resolve({ page: "2", show: "over" }),
      })
    );
    expect(loads.loadAllWork).toHaveBeenCalledWith("tok", "gaa", {
      over: true,
      page: 2,
    });
    expect(screen.getByText("Page 2 of 3")).toBeVisible();
  });

  it("links to the last page when a list shrinks", async () => {
    loads.loadAllWork.mockResolvedValue(
      ok({ me: ALL, orders: { count: 50, data: [] } })
    );
    await show(
      WorkOrdersPage({
        params,
        searchParams: Promise.resolve({ page: "2", show: "all" }),
      })
    );
    expect(screen.getByRole("link", { name: "Last page" })).toHaveAttribute(
      "href",
      "/gaa/work?show=all&page=1"
    );
  });
});

describe("one work order", () => {
  const open = (
    extra: object,
    me: object = ALL,
    people: object[] | null = null
  ) => {
    loads.loadOrder.mockResolvedValue(
      ok({
        me,
        order: order(extra),
        people: people && { all: true, list: people },
      })
    );
    return show(WorkOrderPage({ params }));
  };
  const mine = { assigned_to: "u-me", status: "in_progress" };

  it("constrains the work and note field to the same grid on narrow screens", async () => {
    const word = "RunwayLighting".repeat(12);
    await open({
      ...mine,
      title: word,
      description: `Fault: ${word}`,
      checks: [check({ label: word })],
    });
    const heading = screen.getByRole("heading", { level: 1, name: word });
    const grid = heading.closest(".grid");
    const note = screen.getByRole("textbox", { name: "Add a note" });
    expect(grid).toHaveClass("grid-cols-1");
    expect(note.closest(".grid")).toBe(grid);
  });

  it("can be given to a person, by somebody who may, until it is done", async () => {
    const may = { ...ALL, assign: true, start: false };
    const people = [
      { name: "Example Person", user_id: "u-me" },
      { name: "Ada", user_id: "u-ada" },
      { name: null, user_id: "u-x" },
    ];
    await open({}, may, people);
    expect(screen.queryByText(SUPERVISOR)).toBeNull();
    const who = screen.getByLabelText<HTMLSelectElement>("Who does the work");
    expect(who).toHaveValue("");
    expect([...who.options].map(({ text }) => text)).toEqual([
      "Choose a person",
      "Example Person (you)",
      "Ada",
      "A member without a name",
    ]);
    expect(who.form).toHaveAttribute("action", "/api/org/gaa/work/wor_1/give");
    expect(new FormData(who.form ?? undefined).get("version")).toBe("4");
    cleanup();
    await open({ ...mine, assigned_to: "u-ada" }, may, people);
    expect(screen.getByText("Give it to somebody else")).toBeVisible();
    expect(screen.queryByRole("option", { name: "Ada" })).toBeNull();
    cleanup();
    await open({ status: "done" }, may, people);
    expect(screen.queryByLabelText("Who does the work")).toBeNull();
    cleanup();
    await open({}, may, null);
    expect(screen.getByText(NO_LIST)).toBeVisible();
    cleanup();
    await open({}, { ...may, assign: false }, null);
    expect(screen.getByText(SUPERVISOR)).toBeVisible();
    expect(screen.queryByText(NO_LIST)).toBeNull();
  });

  it("can be finished only once the needed checks are done", async () => {
    await open({ ...mine, checks: [check()] });
    expect(screen.getByText(NEEDED)).toBeVisible();
    expect(screen.queryByRole("button", { name: FINISH })).toBeNull();
    const post = vi.fn(() => Promise.resolve(Response.json({ kind: "ok" })));
    vi.stubGlobal("fetch", post);
    fireEvent.click(screen.getByRole("button", { name: DONE }));
    await screen.findByRole("button", { name: FINISH });
    expect(screen.queryByText(NEEDED)).toBeNull();
    const [, sent] = post.mock.calls[0] as unknown as [
      string,
      { body: string },
    ];
    expect(JSON.parse(sent.body)).toMatchObject({ done: "yes", opening: "2" });
  });

  it("stays not done when the tick was not kept", async () => {
    await open({ ...mine, checks: [check()] });
    const answer = { kind: "conflict", message: "Not kept." };
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json(answer, { status: 409 })))
    );
    fireEvent.click(screen.getByRole("button", { name: DONE }));
    expect(await screen.findByText("Not kept.")).toBeVisible();
    expect(screen.getByText(NEEDED)).toBeVisible();
    expect(screen.queryByRole("button", { name: FINISH })).toBeNull();
  });

  it("is not finished while a photo of it waits", async () => {
    await open(mine);
    const post = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: "f1" }))
      .mockResolvedValueOnce(
        Response.json({ kind: "conflict", message: "It is closed." })
      )
      .mockResolvedValue(Response.json({ kind: "failed", message: "No." }));
    vi.stubGlobal("fetch", post);
    fireEvent.change(screen.getByLabelText("Add a photo"), {
      target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
    });
    const leave = await screen.findByRole("button", { name: "Leave it out" });
    fireEvent.click(screen.getByRole("button", { name: FINISH }));
    expect(await screen.findByText(PHOTO_WAITS)).toBeVisible();
    expect(post).toHaveBeenCalledTimes(2);
    // Refused for good: there has to be a way out.
    fireEvent.click(leave);
    expect(screen.queryByText("It is closed.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: FINISH }));
    await screen.findByText("No.");
    expect(post).toHaveBeenCalledTimes(3);
  });

  it("offers nothing for a photo that is still going on the order", async () => {
    await open(mine);
    const post = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: "f1" }))
      .mockReturnValue(new Promise(() => undefined));
    vi.stubGlobal("fetch", post);
    fireEvent.change(screen.getByLabelText("Add a photo"), {
      target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
    });
    await screen.findByText("Putting the photo on the work order…");
    expect(screen.queryByRole("button", { name: "Leave it out" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: FINISH }));
    expect(await screen.findByText(PHOTO_WAITS)).toBeVisible();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("does not wait for an optional check", async () => {
    await open({ ...mine, checks: [check({ required: false })] });
    expect(screen.getByRole("button", { name: FINISH })).toBeVisible();
  });

  it("does not let one person start the work of another", async () => {
    await open({
      assigned_to: "u2",
      assigned_to_name: "Ada",
      status: "assigned",
    });
    expect(screen.queryByRole("button", { name: START })).toBeNull();
    expect(screen.getByText("With Ada.")).toBeVisible();
  });

  it("takes nothing more once it is closed", async () => {
    await open({ status: "closed" });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  describe("finished work", () => {
    const done = {
      completed_by: "u2",
      completed_by_name: "Ada",
      status: "done",
    };

    it("is closed or sent back by somebody else", async () => {
      await open(done);
      expect(screen.getByRole("button", { name: CLOSE })).toBeVisible();
      expect(screen.getByLabelText("What is not right?")).toBeRequired();
    });

    it("is not closed by the person who did it, or without the key", async () => {
      await open({ ...done, completed_by: "u-me" });
      expect(screen.queryByRole("button", { name: CLOSE })).toBeNull();
      cleanup();
      await open(done, { ...ALL, close: false });
      expect(screen.queryByRole("button", { name: CLOSE })).toBeNull();
      expect(screen.getByText(OTHER)).toBeVisible();
    });
  });

  it("shows a step it does not know in neutral words", async () => {
    const at = "2026-12-24T12:00:00Z";
    await open({ history: [{ at, recorded_at: at, what: "later_step" }] });
    expect(screen.getByText(UPDATED)).toBeInTheDocument();
  });

  it("says that the fault was accepted while the work is not over", async () => {
    const at = "2026-12-24T12:00:00Z";
    const history = [{ at, recorded_at: at, what: "finding_accepted" }];
    await open({ history, status: "in_progress" });
    expect(screen.getByText(ACCEPTED)).toBeVisible();
    cleanup();
    await open({ history, status: "closed" });
    expect(screen.queryByText(ACCEPTED)).toBeNull();
  });

  it("shows words for a photo that is not for this person", async () => {
    const line = {
      created_at: "2026-12-24T12:00:00Z",
      file_id: "f1",
      id: "l1",
    };
    await open({ lines: [line] });
    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByText("Photo not available")).toBeVisible();
    expect(screen.queryByRole("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: AGAIN }));
    expect(screen.getByRole("img")).toBeVisible();
  });

  it("says to sign in again when the session ended before a photo was added", async () => {
    await open(mine);
    vi.stubGlobal(
      "fetch",
      vi.fn((address: string) =>
        Promise.resolve(
          address.startsWith("/api/photos/")
            ? Response.json({ id: "f9" }, { status: 201 })
            : Response.json({ error: "signed-out" }, { status: 401 })
        )
      )
    );
    fireEvent.change(screen.getByLabelText("Add a photo"), {
      target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your session ended: sign in again in a new tab"
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  it("puts a photo on the order, and tries again under the same key", async () => {
    await open(mine);
    const post = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: "f1" }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json({ kind: "ok" }));
    vi.stubGlobal("fetch", post);
    fireEvent.change(screen.getByLabelText("Add a photo"), {
      target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByRole("img");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    expect(post.mock.calls[0]?.[1].headers).toMatchObject({
      "x-ops-writer": "u-me",
    });
    const [, first, second] = post.mock.calls.map(([, init]) => init.body);
    expect(second).toBe(first);
    expect(JSON.parse(first as string)).toMatchObject({
      file_id: "f1",
      writer: "u-me",
    });
  });
});
