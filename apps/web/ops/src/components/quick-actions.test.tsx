import { CHECK_SIGN_IN_EVENT } from "@barrelsgd/admin-kit/lib/session-lock";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickActions } from "@/components/quick-actions";
import { WriterProvider } from "@/components/writer";
import { dropAllWords } from "@/lib/kept-words";
import { noticeFrom, noticeFromFlash } from "@/lib/notice";

afterEach(() => {
  cleanup();
  dropAllWords();
  vi.unstubAllGlobals();
});

const WHAT_HAPPENED = /What happened/u;

const props = {
  categories: [{ id: "c1", name: "Bird strike" }],
  logs: [{ id: "l1", name: "Tower log" }],
  org: "gaa",
};

describe("QuickActions", () => {
  it("gives both submit buttons a 44px minimum below lg", () => {
    render(<QuickActions {...props} />);
    for (const name of ["Add entry", "Open incident"]) {
      expect(screen.getByRole("button", { name })).toHaveClass(
        "max-lg:min-h-11"
      );
    }
  });

  it("uses base text below lg on inputs, selects and text areas", () => {
    render(<QuickActions {...props} />);
    for (const field of [
      screen.getByLabelText("Title"),
      screen.getByRole("combobox"),
      screen.getByLabelText(WHAT_HAPPENED),
    ]) {
      expect(field).toHaveClass("text-base", "lg:text-sm");
    }
  });

  it("renders real forms that post without scripts", () => {
    render(<QuickActions {...props} />);
    const forms = document.querySelectorAll("form");
    expect([...forms].map((f) => f.getAttribute("action"))).toEqual([
      "/api/org/gaa/log-entry",
      "/api/org/gaa/incident",
    ]);
    for (const f of forms) expect(f.method).toBe("post");
  });

  it("keeps what was typed when the page turns out to be locked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({}, { status: 401 })))
    );
    const looked = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener(CHECK_SIGN_IN_EVENT, looked);
    render(<QuickActions {...props} />);
    const field = screen.getByLabelText(WHAT_HAPPENED);
    fireEvent.change(field, { target: { value: "Runway swept" } });
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    expect(
      await screen.findByText("Not saved yet. Send it again.")
    ).toBeVisible();
    window.removeEventListener(CHECK_SIGN_IN_EVENT, looked);
    expect(looked).toHaveBeenCalledTimes(1);
    expect(field).toHaveValue("Runway swept");
  });

  it("sends who opened the page with both forms", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(Response.json({ kind: "ok" }, { status: 201 }))
      );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <WriterProvider id="user-a">
        <QuickActions {...props} />
      </WriterProvider>
    );
    fireEvent.change(screen.getByLabelText(WHAT_HAPPENED), {
      target: { value: "Runway swept" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    await waitFor(() => expect(screen.getByText("Entry added.")).toBeVisible());
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Bird strike" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open incident" }));
    await waitFor(() =>
      expect(screen.getByText("Incident opened.")).toBeVisible()
    );
    const sent = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(sent).toMatchObject([{ writer: "user-a" }, { writer: "user-a" }]);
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

describe("Now drafts", () => {
  const show = (logs = [{ id: "example", name: "Example log" }]) =>
    render(
      <WriterProvider id="fixture-a">
        <QuickActions
          {...props}
          categories={[{ id: "example", name: "Example category" }]}
          logs={logs}
        />
      </WriterProvider>
    );
  const type = (label: string | RegExp, value: string) =>
    fireEvent.input(screen.getByLabelText(label), { target: { value } });

  it("shows the current log before sending the restored entry", async () => {
    const desk = { id: "desk", name: "Desk log" };
    const tower = { id: "tower", name: "Tower log" };
    const apron = { id: "apron", name: "Apron log" };
    show([desk, tower, apron]);
    type("Log", "apron");
    type(WHAT_HAPPENED, "Example entry");
    cleanup();
    show([tower, desk, apron]);
    expect(screen.getByRole("term")).toHaveTextContent("Log");
    expect(screen.getByRole("definition")).toHaveTextContent("Tower log");
    const sent = vi.fn().mockResolvedValue(Response.json({}, { status: 201 }));
    vi.stubGlobal("fetch", sent);
    const save = screen.getByRole("button", { name: "Add entry" });
    fireEvent.click(save);
    expect(sent).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Use the current text" })
    );
    fireEvent.click(save);
    await screen.findByText("Entry added.");
    expect(JSON.parse(sent.mock.calls[0]?.[1].body)).toMatchObject({
      logId: "tower",
      text: "Example entry",
    });
  });

  it.each([
    [WHAT_HAPPENED, "Add entry", "Entry added."],
    ["Title", "Open incident", "Incident opened."],
  ])(
    "keeps later typing as soon as %s is saved",
    async (field, button, result) => {
      show();
      type(field, "First words");
      let finish: (response: Response) => void = () => undefined;
      const sent = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          })
      );
      vi.stubGlobal("fetch", sent);
      fireEvent.click(screen.getByRole("button", { name: button }));
      expect(sent).toHaveBeenCalledOnce();
      type(field, "Later words");
      finish(Response.json({}, { status: 201 }));
      expect(
        await screen.findByText(
          `${result} What you typed afterward is still here.`
        )
      ).toBeVisible();
      cleanup();
      show();
      expect(screen.getByLabelText(field)).toHaveValue("Later words");
    }
  );

  it("restores both entries independently and clears only the saved one", async () => {
    const initial = show();
    type(WHAT_HAPPENED, "Example entry");
    type("Title", "Example incident");
    fireEvent.click(screen.getByLabelText("This is an exercise"));
    initial.unmount();
    const returned = show();
    expect(screen.getByLabelText(WHAT_HAPPENED)).toHaveValue("Example entry");
    expect(screen.getByLabelText("Title")).toHaveValue("Example incident");
    expect(screen.getByLabelText("This is an exercise")).toBeChecked();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ kind: "ok" }, { status: 201 }))
    );
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    expect(await screen.findByText("Entry added.")).toBeVisible();
    returned.unmount();
    show();
    expect(screen.getByLabelText(WHAT_HAPPENED)).toHaveValue("");
    expect(screen.getByLabelText("Title")).toHaveValue("Example incident");
  });
});
