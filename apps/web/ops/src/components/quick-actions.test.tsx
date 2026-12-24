import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickActions } from "@/components/quick-actions";
import { noticeFrom, noticeFromFlash } from "@/lib/notice";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const WHAT_HAPPENED = /What happened/u;

const props = {
  categories: [{ id: "c1", name: "Bird strike" }],
  logs: [{ id: "l1", name: "Tower log" }],
  org: "gaa",
};

describe("QuickActions", () => {
  it("renders real forms that post without scripts", () => {
    render(<QuickActions {...props} />);
    const forms = document.querySelectorAll("form");
    expect([...forms].map((f) => f.getAttribute("action"))).toEqual([
      "/api/org/gaa/log-entry",
      "/api/org/gaa/incident",
    ]);
    for (const f of forms) expect(f.method).toBe("post");
  });

  it("adds a log entry in place and tells the controller", async () => {
    const onDone = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ kind: "ok", message: "ok" }), {
        status: 201,
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<QuickActions {...props} onDone={onDone} />);
    fireEvent.change(screen.getByLabelText(WHAT_HAPPENED), {
      target: { value: "Runway swept" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    await waitFor(() => expect(screen.getByText("Entry added.")).toBeVisible());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/org/gaa/log-entry",
      expect.objectContaining({ method: "POST" })
    );
    expect(onDone).toHaveBeenCalled();
  });

  it("asks when it happened, fills nothing in, and says a typed time back", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<QuickActions {...props} />);
    const [when] = screen.getAllByLabelText("When it happened (optional)");
    expect(when).toHaveValue("");
    fireEvent.change(screen.getByLabelText(WHAT_HAPPENED), {
      target: { value: "Runway swept" },
    });
    fireEvent.change(when as HTMLElement, {
      target: { value: "2026-12-23T08:05" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    expect(
      await screen.findByText(
        "Entry added. Recorded as happening on 23 Dec 2026, 08:05."
      )
    ).toBeVisible();
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toMatchObject({
      occurred_at: "2026-12-23T08:05",
    });
  });

  it("fills in the airport the logs name and says where from", () => {
    const options = [{ code: "TGPY", name: "Maurice Bishop (TGPY)" }];
    const known = { code: "TGPY", from: "Duty log" };
    const { unmount } = render(
      <QuickActions {...props} airports={{ known, options }} />
    );
    const field = screen.getByLabelText("Airport (optional)");
    expect(field).toHaveValue("TGPY");
    expect(field).toHaveAccessibleDescription(
      "Filled in from your ops log: Duty log. Change it if it happened elsewhere."
    );
    unmount();
    render(<QuickActions {...props} airports={{ known: null, options }} />);
    expect(screen.getByLabelText("Airport (optional)")).toHaveValue("");
  });

  it("offers the categories of the chosen log, and places used before", () => {
    const one = {
      categories: [{ id: "k1", name: "Fuel" }],
      id: "l1",
      name: "A",
    };
    const two = {
      categories: [{ id: "k2", name: "Birds" }],
      id: "l2",
      name: "B",
    };
    const bare = { categories: [], id: "l3", name: "C" };
    render(
      <QuickActions
        {...props}
        categories={[]}
        logs={[one, two, bare]}
        places={["Stand 2"]}
      />
    );
    const names = () =>
      within(screen.getByLabelText("Category (optional)"))
        .getAllByRole("option")
        .map((option) => option.textContent);
    expect(names()).toEqual(["No category", "Fuel"]);
    const category = screen.getByLabelText("Category (optional)");
    fireEvent.change(category, { target: { value: "k1" } });
    const log = screen.getByLabelText("Log");
    fireEvent.change(log, { target: { value: "l2" } });
    expect(names()).toEqual(["No category", "Birds"]);
    expect(screen.getByLabelText("Category (optional)")).toHaveValue("");
    fireEvent.change(log, { target: { value: "l3" } });
    expect(screen.queryByLabelText("Category (optional)")).toBeNull();
    const [place] = screen.getAllByLabelText<HTMLInputElement>(
      "Location (optional)"
    );
    expect(place?.list?.options[0]?.value).toBe("Stand 2");
  });

  it("names the log of each category in the page without scripts", () => {
    const logs = [
      { categories: [{ id: "k1", name: "Fuel" }], id: "l1", name: "A" },
      { categories: [{ id: "k2", name: "Birds" }], id: "l2", name: "B" },
    ];
    const page = renderToString(
      <QuickActions {...props} categories={[]} logs={logs} />
    );
    expect(page).toContain('<optgroup label="A">');
    expect(page).toContain('<optgroup label="B">');
  });

  it("keeps a log and category chosen before the page ran", () => {
    const logs = [
      { categories: [{ id: "k1", name: "Fuel" }], id: "l1", name: "A" },
      { categories: [{ id: "k2", name: "Birds" }], id: "l2", name: "B" },
    ];
    const page = <QuickActions {...props} categories={[]} logs={logs} />;
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = renderToString(page);
    for (const [name, value] of [
      ["logId", "l2"],
      ["category_id", "k2"],
    ]) {
      const select = container.querySelector<HTMLSelectElement>(
        `[name=${name}]`
      );
      if (select) select.value = value as string;
    }
    render(page, { container, hydrate: true });
    expect(screen.getByLabelText("Log")).toHaveValue("l2");
    expect(screen.getByLabelText("Category (optional)")).toHaveValue("k2");
  });

  it("says that an early category of another log was cleared", () => {
    const logs = [
      { categories: [{ id: "k1", name: "Fuel" }], id: "l1", name: "A" },
      { categories: [{ id: "k2", name: "Birds" }], id: "l2", name: "B" },
    ];
    const page = <QuickActions {...props} categories={[]} logs={logs} />;
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = renderToString(page);
    const early =
      container.querySelector<HTMLSelectElement>("[name=category_id]");
    if (early) early.value = "k2";
    render(page, { container, hydrate: true });
    const CLEARED = "is of another log, so it was cleared";
    expect(screen.getByText(CLEARED, { exact: false })).toBeVisible();
    expect(screen.getByLabelText("Category (optional)")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Category (optional)"), {
      target: { value: "k1" },
    });
    expect(screen.queryByText(CLEARED, { exact: false })).toBeNull();
  });

  it("shows the first log with its own categories after an entry went in", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 201 }))
    );
    const logs = [
      { categories: [{ id: "k1", name: "Fuel" }], id: "l1", name: "A" },
      { categories: [{ id: "k2", name: "Birds" }], id: "l2", name: "B" },
    ];
    render(<QuickActions {...props} categories={[]} logs={logs} />);
    fireEvent.change(screen.getByLabelText("Log"), { target: { value: "l2" } });
    fireEvent.change(screen.getByLabelText("Category (optional)"), {
      target: { value: "k2" },
    });
    fireEvent.change(screen.getByLabelText(WHAT_HAPPENED), {
      target: { value: "Runway swept" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    await screen.findByText("Entry added.");
    expect(screen.getByLabelText("Log")).toHaveValue("l1");
    const category = screen.getByLabelText("Category (optional)");
    expect(category).toHaveValue("");
    expect(category).toHaveTextContent("Fuel");
  });

  it("shows the refusal and keeps what was typed", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ kind: "forbidden", message: "Not allowed." }),
            { status: 403 }
          )
        )
    );
    render(<QuickActions {...props} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Bird strike" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open incident" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not allowed.");
    expect(screen.getByLabelText("Title")).toHaveValue("Bird strike");
  });
});

describe("noticeFrom", () => {
  it("words only known codes", () => {
    expect(noticeFrom("ok", "incident")).toEqual({
      good: true,
      text: "Incident opened.",
    });
    expect(noticeFrom("<script>", "entry")).toBeNull();
    expect(noticeFrom("ok", "other")).toBeNull();
    expect(noticeFrom("forbidden", "entry")?.good).toBe(false);
  });
});

describe("noticeFromFlash", () => {
  it("reads only a well-formed flash value", () => {
    expect(noticeFromFlash("ok.entry")).toEqual({
      good: true,
      text: "Entry added.",
    });
    expect(noticeFromFlash("too-large.incident")?.good).toBe(false);
    expect(noticeFromFlash(undefined)).toBeNull();
    expect(noticeFromFlash("ok")).toBeNull();
    expect(noticeFromFlash("ok.entry.extra")).toBeNull();
    expect(noticeFromFlash("<script>.entry")).toBeNull();
  });
});
