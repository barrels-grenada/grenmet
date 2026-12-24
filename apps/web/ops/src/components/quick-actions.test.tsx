import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
