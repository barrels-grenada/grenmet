import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const NO_REPLY = /no answer came back/iu;
const UUID = /^[0-9a-f-]{36}$/u;
const goTo = vi.hoisted(() => vi.fn());
const leaveFor = vi.hoisted(() => vi.fn());
const readAgain = vi.hoisted(() => vi.fn());
vi.mock("@/lib/next-page", async () => ({
  ...(await vi.importActual<typeof import("@/lib/next-page")>(
    "@/lib/next-page"
  )),
  goTo,
  leaveFor,
  readAgain,
}));

import { dropAllWords } from "@/lib/kept-words";
import { SEND_AGAIN } from "@/lib/once";
import { KeptForm } from "./kept-form";
import { WriterProvider } from "./writer";

const STILL_SENDING_NOTE = /It is still being sent\./u;
const NO_ANSWER_NOTE = /no answer came back/u;

afterEach(() => {
  cleanup();
  dropAllWords();
  goTo.mockClear();
  vi.unstubAllGlobals();
});

const STOPPED = /^This is not saved yet/u;
const NEW_TAB = /in a new tab$/u;

/** Whether the browser would ask before the page is left. */
function leaving() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function draw() {
  render(
    <KeptForm action="/api/org/gaa/daily/olr_1/save">
      <label>
        Remark
        <textarea name="remark" />
      </label>
      <button name="intent" type="submit" value="save">
        Save
      </button>
      <button name="intent" type="submit" value="send">
        Send
      </button>
    </KeptForm>
  );
  const field = screen.getByLabelText<HTMLTextAreaElement>("Remark");
  fireEvent.change(field, { target: { value: "A long day" } });
  return field;
}

const UNSURE = "We could not confirm whether this was saved.";

function answer(status: number, body: object) {
  const fetchMock = vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify(body), { status }))
    );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("KeptForm", () => {
  it("sends the person to look first when it may be saved", async () => {
    const field = draw();
    answer(502, { kind: "unsure", message: UNSURE });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(UNSURE);
    // The focus follows the text a moment later.
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
    expect(screen.getByRole("link", { name: NEW_TAB })).toBeInTheDocument();
    expect(field).toHaveValue("A long day");
  });

  it("is a plain form without scripts", () => {
    draw();
    const form = document.querySelector("form");
    expect(form?.getAttribute("action")).toBe("/api/org/gaa/daily/olr_1/save");
    expect(form?.method).toBe("post");
  });

  it("sends the pressed button and keeps the text when refused", async () => {
    const fetchMock = answer(409, {
      kind: "conflict",
      message: "Someone else changed this report.",
    });
    const field = draw();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Someone else changed this report."
    );
    expect(field.value).toBe("A long day");
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toEqual({
      remark: "A long day",
      intent: "send",
    });
  });

  it("leaves a page that the person may not see any more, whatever is typed there", async () => {
    goTo.mockClear();
    render(
      <>
        <KeptForm action="/api/tickets/1/write">
          <textarea aria-label="Message" name="text" />
        </KeptForm>
        <KeptForm action="/api/tickets/1/pass-on">
          <input aria-label="Reason" name="reason" />
          <button type="submit">Pass on</button>
        </KeptForm>
      </>
    );
    const message = screen.getByLabelText("Message");
    const reason = screen.getByLabelText("Reason");
    fireEvent.input(message, { target: { value: "Which printer?" } });
    fireEvent.input(reason, { target: { value: "Not ours" } });
    expect(leaving()).toBe(true);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => {
        // Typed while the answer was on its way.
        fireEvent.input(reason, { target: { value: "Not ours at all" } });
        const said = { gone: true, kind: "ok", message: "Ok", to: "/tickets" };
        return Promise.resolve(Response.json(said, { status: 201 }));
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Pass on" }));
    await waitFor(() =>
      expect(leaveFor).toHaveBeenCalledWith(
        new URL("/tickets", window.location.href).href
      )
    );
    expect(goTo).not.toHaveBeenCalled();
    expect(leaving()).toBe(false);
  });

  it("leaves the page after a success, also when it stands on #new", async () => {
    window.history.replaceState(null, "", "/gaa/actions?kind=a.b&id=1#new");
    const here = window.location.href.replace("#new", "");
    answer(201, { kind: "ok", message: "Done." });
    draw();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith(here));

    cleanup();
    answer(201, { kind: "ok", to: "/gaa/actions?made=ole_1#ole_1" });
    draw();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(goTo).toHaveBeenLastCalledWith(
        `${window.location.origin}/gaa/actions?made=ole_1#ole_1`
      )
    );
  });

  it("offers to read the page again when only a part went through", async () => {
    answer(207, { kind: "partial", message: "Your text is saved." });
    draw();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByRole("button", { name: "Read the page again" })
    ).toBeInTheDocument();
  });

  it("brings back, after a reload, the field that was not saved", async () => {
    answer(207, { kind: "partial", message: "Not sent." });
    const reload = vi.fn();
    vi.stubGlobal("location", { href: "http://localhost/", reload });
    const page = (writer: string) => (
      <WriterProvider id={writer}>
        <KeptForm action="/save" keep="reason">
          <input aria-label="Reason" name="reason" />
          <button type="submit">Send</button>
        </KeptForm>
      </WriterProvider>
    );
    const refusedThenRead = async (next: string) => {
      render(page("u-1"));
      fireEvent.change(screen.getByLabelText("Reason"), {
        target: { value: "A late entry" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Read the page again" })
      );
      cleanup();
      render(page(next));
      return screen.getByLabelText<HTMLInputElement>("Reason");
    };
    expect(await refusedThenRead("u-1")).toHaveValue("A late entry");
    cleanup();
    // Somebody else signed in meanwhile.
    expect(await refusedThenRead("u-2")).toHaveValue("");
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it.each(["ok", "partial"])(
    "returns the reason entered while the report saves with answer %s",
    async (kind) => {
      let resolve!: (response: Response) => void;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Promise<Response>((done) => {
              resolve = done;
            })
        )
      );
      const reload = vi.fn();
      vi.stubGlobal("location", { href: "http://localhost/", reload });
      const open = () =>
        render(
          <WriterProvider id="report-writer">
            <KeptForm action="/daily/save" comesBack keep="reason">
              <input aria-label="Reason" name="reason" />
              <textarea aria-label="Duty note" name="note" />
              <button name="intent" type="submit" value="save">
                Save
              </button>
            </KeptForm>
          </WriterProvider>
        );
      open();
      fireEvent.input(screen.getByLabelText("Reason"), {
        target: { value: "The final count" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      fireEvent.input(screen.getByLabelText("Duty note"), {
        target: { value: "A later note" },
      });
      resolve(Response.json({ kind, message: "Saved the report." }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Read the page again" })
      );
      expect(reload).toHaveBeenCalledOnce();
      cleanup();
      open();
      expect(screen.getByLabelText("Reason")).toHaveValue("The final count");
    }
  );

  it("points to a new tab when the page changed, and keeps the text", async () => {
    window.history.replaceState(null, "", "/gaa/daily/olr_1/edit");
    answer(409, { kind: "conflict", message: "It was saved again." });
    const field = draw();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const link = await screen.findByRole("link", { name: NEW_TAB });
    expect(link).toHaveAttribute("href", "/gaa/daily/olr_1/edit");
    expect(link).toHaveAttribute("target", "_blank");
    expect(field.value).toBe("A long day");
  });

  it("warns before the page is left with text that is not saved", async () => {
    goTo.mockClear();
    const field = draw();
    expect(leaving()).toBe(false);
    fireEvent.input(field, { target: { value: "Typed" } });
    expect(leaving()).toBe(true);
    answer(409, { kind: "conflict", message: "No." });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("alert");
    expect(leaving()).toBe(true);
    answer(201, { kind: "ok" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(goTo).toHaveBeenCalled());
    expect(leaving()).toBe(false);
  });

  it("stays for the text of another form, and does not go in twice", async () => {
    goTo.mockClear();
    render(
      <KeptForm action="/other">
        <input aria-label="Other" name="other" />
      </KeptForm>
    );
    fireEvent.input(screen.getByLabelText("Other"), {
      target: { value: "Not saved" },
    });
    const fetchMock = answer(201, { kind: "ok" });
    draw();
    const save = screen.getByRole("button", { name: "Save" });
    fireEvent.click(save);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Another part of this page"
    );
    fireEvent.click(save);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(save.closest("[inert]")).not.toBeNull();
    expect(goTo).not.toHaveBeenCalled();
  });

  it("keeps the page open while another save finishes", async () => {
    let finish: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((action: string) =>
        action === "/check"
          ? new Promise<Response>((resolve) => {
              finish = resolve;
            })
          : Promise.resolve(Response.json({ kind: "ok" }))
      )
    );
    render(
      <>
        <KeptForm
          action="/check"
          stay={{ prepare: () => undefined, saved: () => "Check saved" }}
        >
          <button type="submit">Save check</button>
        </KeptForm>
        <KeptForm action="/note">
          <button type="submit">Add note</button>
        </KeptForm>
      </>
    );
    fireEvent.click(screen.getByRole("button", { name: "Save check" }));
    const note = screen.getByRole("button", { name: "Add note" });
    fireEvent.click(note);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "still being saved"
    );
    expect(note.closest("[inert]")).not.toBeNull();
    expect(goTo).not.toHaveBeenCalled();
    finish(Response.json({ kind: "ok" }));
    expect(await screen.findByText("Check saved")).toBeInTheDocument();
  });

  it("does not end the record while another form is on its way", async () => {
    let finish: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <>
        <KeptForm
          action="/answer"
          stay={{ prepare: () => undefined, saved: () => "Kept" }}
        >
          <button type="submit">In order</button>
        </KeptForm>
        <KeptForm action="/pause" last>
          <button type="submit">Pause</button>
        </KeptForm>
      </>
    );
    fireEvent.click(screen.getByRole("button", { name: "In order" }));
    const pause = screen.getByRole("button", { name: "Pause" });
    fireEvent.click(pause);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "still being saved"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    finish(Response.json({ kind: "ok" }));
    await screen.findByText("Kept");
    fireEvent.click(pause);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The other way round: the page is about to go, so an answer would be lost.
    fireEvent.click(screen.getByRole("button", { name: "In order" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "still being saved"
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("says that a record has ended when other text keeps the page open", async () => {
    goTo.mockClear();
    answer(201, { kind: "ok" });
    render(
      <>
        <KeptForm action="/other">
          <input aria-label="Other" name="other" />
        </KeptForm>
        <KeptForm action="/pause" last>
          <button type="submit">Pause</button>
        </KeptForm>
      </>
    );
    fireEvent.input(screen.getByLabelText("Other"), {
      target: { value: "Not saved" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved.");
    expect(
      screen.getByRole("button", { name: "Read the page again" })
    ).toBeVisible();
    expect(goTo).not.toHaveBeenCalled();
  });

  it("keeps text typed in another form while a decision is being saved", async () => {
    goTo.mockClear();
    let finish: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
      )
    );
    render(
      <KeptForm action="/approve" ends>
        <input aria-label="Approval note" name="note" />
        <button type="submit">Approve</button>
      </KeptForm>
    );
    const other = render(
      <KeptForm action="/refuse" ends>
        <input aria-label="Reason" name="note" />
      </KeptForm>
    );
    fireEvent.input(screen.getByLabelText("Approval note"), {
      target: { value: "Agreed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const reason = screen.getByLabelText("Reason");
    fireEvent.input(reason, {
      target: { value: "Too dear" },
    });
    finish(Response.json({ kind: "ok", to: "/gaa/work" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved.");
    expect(goTo).not.toHaveBeenCalled();
    expect(reason).toHaveValue("Too dear");
    expect(leaving()).toBe(true);
    other.unmount();
    expect(leaving()).toBe(false);
  });

  it("sends once when pressed twice, and can be tried again", async () => {
    const fetchMock = answer(502, { kind: "failed", message: "Try again." });
    draw();
    const save = screen.getByRole("button", { name: "Save" });
    fireEvent.click(save);
    fireEvent.click(save);
    await screen.findByRole("alert");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(save);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("stays when something was typed while the save was on its way", async () => {
    goTo.mockClear();
    let finish: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          })
      )
    );
    const field = draw();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.change(field, { target: { value: "A long day and a night" } });
    finish(new Response(JSON.stringify({ kind: "ok" }), { status: 201 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("is not saved");
    expect(goTo).not.toHaveBeenCalled();
    expect(field.value).toBe("A long day and a night");
  });
});

describe("a link on an iPhone, which never asks before a page is left", () => {
  function pressLink() {
    const link = document.createElement("a");
    link.href = "/gaa/work";
    document.body.append(link);
    return { link, press: () => fireEvent.click(link) };
  }

  it("stops once at text that is not saved, and then lets the person go", () => {
    vi.stubGlobal("navigator", { maxTouchPoints: 5, userAgent: "iPhone" });
    const field = draw();
    fireEvent.input(field, { target: { value: "A longer day" } });
    const { link, press } = pressLink();
    expect(press()).toBe(false);
    expect(screen.getByText(STOPPED)).toHaveFocus();
    expect(press()).toBe(true);
    // What is typed after that is new.
    fireEvent.input(field, { target: { value: "The longest day" } });
    expect(press()).toBe(false);
    link.remove();
  });

  it("leaves a link alone when nothing is typed, or the browser asks itself", () => {
    vi.stubGlobal("navigator", { maxTouchPoints: 5, userAgent: "iPhone" });
    render(<KeptForm action="/x">{null}</KeptForm>);
    const { link, press } = pressLink();
    expect(press()).toBe(true);
    cleanup();
    vi.stubGlobal("navigator", { maxTouchPoints: 0, userAgent: "Macintosh" });
    fireEvent.input(draw(), { target: { value: "A longer day" } });
    expect(press()).toBe(true);
    link.remove();
  });
});

describe("a form that comes back", () => {
  const KEPT = "What you filled in was kept. It is not sent yet.";
  const ACTION = "/api/tickets/new";

  function open(who: string, once: string, action = ACTION, keep?: string) {
    render(
      <WriterProvider id={who}>
        <KeptForm action={action} comesBack keep={keep} once={once}>
          <input name="version" type="hidden" value={once} />
          <input name="opened_at" type="hidden" value={once} />
          <label>
            Computers
            <input name="kind" type="radio" value="computers" />
          </label>
          <label>
            Other
            <input name="kind" type="radio" value="other" />
          </label>
          <textarea aria-label="What" name="what" />
          <select aria-label="Who" defaultValue="" name="who">
            <option value="">Choose</option>
            {who === "ana" && once === "2" ? null : (
              <option value="ben">Ben</option>
            )}
          </select>
          <button type="submit">Send</button>
        </KeptForm>
      </WriterProvider>
    );
    return screen.getByLabelText<HTMLTextAreaElement>("What");
  }

  function fill(what: HTMLTextAreaElement) {
    fireEvent.click(screen.getByLabelText("Other"));
    fireEvent.input(screen.getByLabelText("Who"), { target: { value: "ben" } });
    fireEvent.input(what, { target: { value: "No light" } });
  }

  const sent = (fetchMock: ReturnType<typeof answer>) =>
    JSON.parse(fetchMock.mock.calls[0]?.[1].body);

  it("shows the words again, and sends them as the same form", async () => {
    fill(open("ana", "1"));
    cleanup();
    expect(leaving()).toBe(false);
    expect(open("ana", "2")).toHaveValue("No light");
    expect(screen.getByRole("status")).toHaveTextContent(KEPT);
    expect(screen.getByLabelText("Other")).toBeChecked();
    expect(screen.getByLabelText("Who")).toHaveValue("");
    expect(screen.getByRole("term")).toHaveTextContent("Who");
    expect(screen.getByText("Ben", { exact: true })).toBeVisible();
    expect(leaving()).toBe(true);
    expect(JSON.stringify({ ...sessionStorage, ...localStorage })).toBe("{}");
    const fetchMock = answer(201, { kind: "ok", message: "Done." });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(goTo).toHaveBeenCalled());
    // The form's id is the first one. Nothing was sent, so the time is the page's.
    expect(sent(fetchMock)).toMatchObject({
      kind: "other",
      opened_at: "2",
      request: "1",
      version: "2",
      what: "No light",
    });
    cleanup();
    expect(open("ana", "3")).toHaveValue("");
  });

  it("names an unavailable field and the text it held", () => {
    const openNote = (offered: boolean) =>
      render(
        <WriterProvider id="ana">
          <KeptForm action={ACTION} comesBack>
            {offered ? <input aria-label="Radio call" name="call" /> : null}
          </KeptForm>
        </WriterProvider>
      );
    openNote(true);
    fireEvent.input(screen.getByLabelText("Radio call"), {
      target: { value: "Tower" },
    });
    cleanup();
    openNote(false);
    expect(screen.getByRole("term")).toHaveTextContent("Radio call");
    expect(screen.getByRole("definition")).toHaveTextContent("Tower");
    expect(screen.queryByLabelText("Radio call")).toBeNull();
  });

  it("never shows them to somebody else, nor to the first one after that", () => {
    fill(open("ana", "1"));
    cleanup();
    expect(open("ben", "2")).toHaveValue("");
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    expect(open("ana", "3")).toHaveValue("");
  });

  it("forgets them when a page without a form is opened by somebody else", () => {
    fill(open("ana", "1"));
    cleanup();
    render(<WriterProvider id="ben">The list</WriterProvider>);
    cleanup();
    expect(open("ana", "2")).toHaveValue("");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("gives another form nothing", () => {
    fill(open("ana", "1"));
    cleanup();
    expect(open("ana", "2", "/api/tickets/1/write")).toHaveValue("");
  });

  it("can be emptied, and is a new form then", async () => {
    fill(open("ana", "1"));
    cleanup();
    const what = open("ana", "2");
    fireEvent.click(screen.getByRole("button", { name: "Clear the form" }));
    expect(what).toHaveValue("");
    expect(screen.getByLabelText("Other")).not.toBeChecked();
    expect(screen.queryByRole("status")).toBeNull();
    expect(leaving()).toBe(false);
    const fetchMock = answer(201, { kind: "ok", message: "Done." });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(goTo).toHaveBeenCalled());
    const { request } = sent(fetchMock);
    expect(request).toHaveLength(36);
    expect(["1", "2"]).not.toContain(request);
    cleanup();
    expect(open("ana", "3")).toHaveValue("");
  });

  it("leaves nothing for the browser to show again once it is sent", async () => {
    const what = open("ana", "1");
    fill(what);
    expect(what.form).toHaveAttribute("autocomplete", "off");
    const shown = () =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true })
      );
    shown();
    expect(readAgain).not.toHaveBeenCalled();
    answer(201, { kind: "ok", message: "Done." });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(goTo).toHaveBeenCalled());
    expect(what).toHaveValue("");
    expect(screen.getByLabelText("Other")).not.toBeChecked();
    shown();
    expect(readAgain).toHaveBeenCalledOnce();
  });

  it.each(["connection", "answer", "service"])(
    "keeps the request when the %s is unavailable",
    async (missing) => {
      const sent = vi
        .fn()
        .mockImplementationOnce(() => {
          if (missing === "connection")
            return Promise.reject(new TypeError("Offline"));
          const body =
            missing === "answer"
              ? "Checking"
              : JSON.stringify({
                  kind: "failed",
                  message: "Example service answer.",
                });
          return Promise.resolve(new Response(body, { status: 502 }));
        })
        .mockResolvedValueOnce(Response.json({ kind: "ok" }, { status: 201 }));
      vi.stubGlobal("fetch", sent);
      fill(open("ana", "1"));
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(SEND_AGAIN);
      cleanup();
      open("ana", "3");
      expect(screen.getByRole("status")).toHaveTextContent(
        "It was sent, but no answer came back. Look for it before sending again."
      );
      expect(screen.getByRole("status")).not.toHaveTextContent(KEPT);
      expect(
        screen.getByText("Sending the same text again makes no second record.")
      ).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(goTo).toHaveBeenCalledOnce());
      const bodies = sent.mock.calls.map(([, init]) => JSON.parse(init.body));
      expect(bodies[1]).toEqual({
        ...bodies[0],
        version: "3",
        request: "1",
      });
    }
  );

  it.each([
    ["ok", 201, ""],
    ["partial", 207, ""],
    ["failed", 422, "No light"],
  ])(
    "shows the returned draft until a late %s answer",
    async (kind, status, value) => {
      let resolve!: (response: Response) => void;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Promise<Response>((done) => {
              resolve = done;
            })
        )
      );
      fill(open("ana", "1"));
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      cleanup();
      const what = open("ana", "3");
      expect(screen.getByRole("status")).toHaveTextContent(
        "It is still being sent."
      );
      expect(screen.queryByText(NO_REPLY)).toBeNull();
      resolve(Response.json({ kind, message: "Example answer." }, { status }));
      expect(
        await screen.findByText(
          kind === "ok" ? "The first send was saved." : "Example answer."
        )
      ).toHaveAttribute("role", "status");
      if (kind === "ok")
        expect(new FormData(what.form ?? undefined).get("request")).toMatch(
          UUID
        );
      expect(what).toHaveValue(value);
      expect(goTo).not.toHaveBeenCalled();
      cleanup();
      expect(open("ana", "4")).toHaveValue(value);
    }
  );

  it("leaves the whole form when the saved answer finds newer words", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          })
      )
    );
    fill(open("ana", "1"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    fireEvent.input(open("ana", "3"), { target: { value: "Later words" } });
    resolve(Response.json({ kind: "ok" }, { status: 201 }));
    await screen.findByText("The first send was saved.");
    // Unchanged choices stay too.
    expect(screen.getByLabelText("Other")).toBeChecked();
    expect(screen.getByLabelText("Who")).toHaveValue("ben");
    const what = screen.getByLabelText<HTMLTextAreaElement>("What");
    expect(what).toHaveValue("Later words");
    expect(screen.getByText("The first send was saved.")).toHaveAttribute(
      "role",
      "status"
    );
    const id = new FormData(what.form ?? undefined).get("request");
    expect(id).toMatch(UUID);
    cleanup();
    const returned = open("ana", "4");
    expect(returned).toHaveValue("Later words");
    expect(new FormData(returned.form ?? undefined).get("request")).toBe(id);
    // A new number, so the page's own time again.
    expect(new FormData(returned.form ?? undefined).get("opened_at")).toBe("4");
    expect(screen.getByLabelText("Other")).toBeChecked();
  });

  it("keeps a newer send under way when the first one is answered", async () => {
    const finish: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            finish.push(done);
          })
      )
    );
    fill(open("ana", "1"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    fireEvent.input(open("ana", "2"), { target: { value: "Later words" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    await act(async () =>
      finish[0]?.(Response.json({ kind: "ok" }, { status: 201 }))
    );
    open("ana", "3");
    expect(screen.getByText("The first send was saved.")).toBeVisible();
    expect(screen.getByText(STILL_SENDING_NOTE)).toBeVisible();
  });

  it("keeps the opening time of a sent form until it is emptied", () => {
    answer(502, { kind: "failed" });
    fill(open("ana", "1"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    const what = open("ana", "2");
    const opened = () => new FormData(what.form ?? undefined).get("opened_at");
    expect(opened()).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Clear the form" }));
    expect(opened()).toBe("2");
  });

  it("keeps the number as sent when its form is emptied by hand", () => {
    answer(502, { kind: "failed" });
    fireEvent.input(open("ana", "1"), { target: { value: "Words" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    const what = open("ana", "2");
    fireEvent.input(what, { target: { value: "" } });
    fireEvent.input(what, { target: { value: "Written again" } });
    cleanup();
    const back = open("ana", "3");
    const sent = new FormData(back.form ?? undefined);
    expect(sent.get("opened_at")).toBe("1");
    expect(sent.get("request")).toBe("1");
  });

  it("keeps the send notice through editing and a refused retry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Offline")));
    fill(open("ana", "1"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("alert");
    cleanup();
    fireEvent.input(open("ana", "3"), { target: { value: "New words" } });
    cleanup();
    expect(open("ana", "4")).toHaveValue("New words");
    expect(screen.getByRole("status")).toHaveTextContent("no answer came back");
    answer(422, { kind: "failed", message: "Choose a time." });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Choose a time."
    );
    expect(screen.getByRole("status")).toHaveTextContent(NO_REPLY);
    cleanup();
    expect(open("ana", "5")).toHaveValue("New words");
    expect(screen.getByRole("status")).toHaveTextContent(NO_REPLY);
  });

  it.each([403, 413])(
    "treats a plain %s response as a refusal",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response("Request refused", { status }))
      );
      fill(open("ana", "1"));
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(await screen.findByRole("alert")).not.toHaveTextContent(
        SEND_AGAIN
      );
      cleanup();
      open("ana", "3");
      expect(screen.getByRole("status")).toHaveTextContent(KEPT);
    }
  );

  it("keeps the reason when a partial answer reaches the returned report", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          })
      )
    );
    const report = () => open("ana", "1", "/daily/save", "what");
    fill(report());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    const reason = report();
    resolve(
      Response.json(
        { kind: "partial", message: "Report saved. Send it when ready." },
        { status: 207 }
      )
    );
    expect(
      await screen.findByText("Report saved. Send it when ready.")
    ).toHaveAttribute("role", "status");
    expect(reason).toHaveValue("No light");
    expect(screen.getByLabelText("Other")).not.toBeChecked();
    expect(leaving()).toBe(true);
    cleanup();
    expect(report()).toHaveValue("No light");
  });

  it("settles an earlier send that is still on its way when a retry is refused", async () => {
    let resolve!: (response: Response) => void;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          })
      )
      .mockResolvedValueOnce(
        Response.json(
          { kind: "failed", message: "Still being saved." },
          { status: 422 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);
    fill(open("ana", "1"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    const what = open("ana", "1");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("status")).toHaveTextContent(
      "It is still being sent."
    );
    resolve(Response.json({ kind: "ok" }, { status: 201 }));
    expect(
      await screen.findByText("The first send was saved.")
    ).toHaveAttribute("role", "status");
    expect(what).toHaveValue("");
  });

  it("keeps the words of a refused form", async () => {
    fill(open("ana", "1"));
    answer(502, { kind: "unsure", message: UNSURE });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("alert");
    cleanup();
    expect(open("ana", "2")).toHaveValue("No light");
  });
});

describe("starting values", () => {
  function open(time: string) {
    render(
      <WriterProvider id="fixture-account">
        <KeptForm action="/api/example" comesBack>
          <input
            aria-label="Time"
            data-draft-start=""
            defaultValue={time}
            name="time"
            type="datetime-local"
          />
          <input aria-label="Note" name="note" />
        </KeptForm>
      </WriterProvider>
    );
  }

  it("returns the time that was offered alongside the note", () => {
    const first = "2027-01-01T09:00";
    const later = "2027-01-01T10:00";
    open(first);
    fireEvent.input(screen.getByLabelText("Note"), {
      target: { value: "A note" },
    });
    cleanup();
    open(later);
    expect(screen.getByLabelText("Time")).toHaveValue(first);
    expect(screen.getByLabelText("Note")).toHaveValue("A note");
    expect(screen.queryByRole("term")).toBeNull();
  });

  it("uses the current starting value when nothing is filled in", () => {
    open("2027-01-01T09:00");
    fireEvent.input(screen.getByLabelText("Note"));
    cleanup();
    open("2027-01-01T10:00");
    expect(screen.getByLabelText("Time")).toHaveValue("2027-01-01T10:00");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("page drafts", () => {
  function open(
    id = "one",
    changed = false,
    privacy?: "on" | "disabled",
    stay = false,
    version = changed ? "v2" : "v1"
  ) {
    return render(
      <WriterProvider id="fixture-account">
        <KeptForm
          action="/api/example"
          comesBack
          once="request"
          stay={
            stay
              ? { prepare: () => undefined, saved: () => "Saved here" }
              : undefined
          }
        >
          <input name="record" type="hidden" value={id} />
          {[
            "version",
            "revision",
            "round",
            "seen",
            "seen_key",
            "state_key",
            "list_version",
          ].map((name) => (
            <input key={name} name={name} type="hidden" value={version} />
          ))}
          <input name="was_team" type="hidden" value={changed ? "v2" : "v1"} />
          <input
            aria-label="Title"
            defaultValue={changed ? "Server title" : "First title"}
            name="title"
          />
          <textarea
            aria-label="Note"
            defaultValue={changed ? "Server note" : ""}
            name="note"
          />
          <label>
            Shift
            <select defaultValue={changed ? "evening" : "morning"} name="shift">
              <option value="morning">Morning shift</option>
              <option value="evening">Evening shift</option>
              <option value="night">Night shift</option>
            </select>
          </label>
          <label>
            Radio call
            <input defaultValue={changed ? "" : "Tower"} name="call" />
          </label>
          <input aria-label="Signature" data-no-draft="" name="signature" />
          <input aria-label="Password" name="password" type="password" />
          <input
            aria-label="Confirm"
            data-no-draft=""
            name="confirmed"
            type="checkbox"
          />
          <input
            aria-label="Choice"
            defaultChecked
            name="choice"
            type="checkbox"
            value="yes"
          />
          {privacy ? (
            <input
              aria-label="Private"
              data-draft-privacy=""
              disabled={privacy === "disabled"}
              name="private"
              type="checkbox"
              value="true"
            />
          ) : null}
          <button type="submit">Save</button>
        </KeptForm>
      </WriterProvider>
    );
  }
  const type = (label: string, value: string) =>
    fireEvent.input(screen.getByLabelText(label), { target: { value } });

  it("restores only edits on the matching record and sends the current version", () => {
    open();
    type("Title", "");
    fireEvent.click(screen.getByLabelText("Choice"));
    cleanup();
    open("two", true);
    expect(screen.getByLabelText("Title")).toHaveValue("Server title");
    cleanup();
    open("one", true);
    expect(screen.getByLabelText("Title")).toHaveValue("");
    expect(screen.getByLabelText("Note")).toHaveValue("Server note");
    expect(screen.getByLabelText("Choice")).not.toBeChecked();
    expect(screen.getByRole("definition")).toHaveTextContent("Server title");
    const form = screen.getByLabelText<HTMLInputElement>("Title").form;
    expect(form && new FormData(form).get("version")).toBe("v2");
  });

  it.each(["Use the current text", "Keep my text"])(
    "sends the current version after choosing %s",
    async (choice) => {
      open();
      type("Title", "My title");
      type("Radio call", "Approach");
      fireEvent.input(screen.getByLabelText("Shift"), {
        target: { value: "night" },
      });
      fireEvent.click(screen.getByLabelText("Choice"));
      cleanup();
      open("one", true);

      expect(
        screen.getAllByRole("term").map((term) => term.textContent)
      ).toEqual(["Title", "Shift", "Radio call"]);
      expect(
        screen.getAllByRole("definition").map((value) => value.textContent)
      ).toEqual(["Server title", "Evening shift", "empty"]);
      const sent = answer(422, { message: "Example response." });
      const save = screen.getByRole("button", { name: "Save" });
      fireEvent.click(save);
      expect(sent).not.toHaveBeenCalled();
      expect(document.activeElement).toHaveTextContent(
        "Choose which text to use before sending."
      );

      fireEvent.click(screen.getByRole("button", { name: choice }));
      fireEvent.click(save);
      await screen.findByText("Example response.");
      expect(JSON.parse(sent.mock.calls[0]?.[1].body)).toMatchObject({
        title: choice === "Keep my text" ? "My title" : "Server title",
        shift: choice === "Keep my text" ? "night" : "evening",
        call: choice === "Keep my text" ? "Approach" : "",
        note: "Server note",
        version: "v2",
      });
      expect(screen.getByLabelText("Choice")).not.toBeChecked();
    }
  );

  it("compares with the first field values until a choice is made", () => {
    open();
    type("Title", "My title");
    cleanup();
    open("one", true);
    type("Title", "My latest title");
    cleanup();
    open("one", true);
    expect(screen.getByRole("definition")).toHaveTextContent("Server title");
    expect(screen.getByLabelText("Title")).toHaveValue("My latest title");
    fireEvent.click(screen.getByRole("button", { name: "Keep my text" }));
    cleanup();
    open("one", true);
    expect(screen.getByLabelText("Title")).toHaveValue("My latest title");
    expect(screen.queryByRole("definition")).toBeNull();
  });

  it("keeps the first version values and sends without a choice for a version change alone", async () => {
    open();
    type("Note", "My note");
    cleanup();
    open("one", false, undefined, false, "v2");
    const sentence = "The record has changed since you started editing.";
    expect(screen.getByRole("status")).toHaveTextContent(sentence);
    type("Note", "My latest note");
    cleanup();
    open("one", false, undefined, false, "v2");
    expect(screen.getByRole("status")).toHaveTextContent(sentence);
    expect(screen.queryByRole("button", { name: "Keep my text" })).toBeNull();
    const sent = answer(422, { message: "Example response." });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Example response.");
    expect(JSON.parse(sent.mock.calls[0]?.[1].body)).toMatchObject({
      note: "My latest note",
      version: "v2",
      revision: "v2",
      round: "v2",
      seen: "v2",
      seen_key: "v2",
      state_key: "v2",
      list_version: "v2",
    });
  });

  it("keeps and restores text with the usual Map methods", () => {
    const groupBy = Map.groupBy;
    Map.groupBy = undefined as unknown as typeof Map.groupBy;
    try {
      open();
      type("Note", "Example note");
      cleanup();
      open();
      expect(screen.getByLabelText("Note")).toHaveValue("Example note");
    } finally {
      Map.groupBy = groupBy;
    }
  });

  it("keeps a typed note and asks for each declaration again", () => {
    open();
    type("Note", "Example note");
    type("Signature", "Fixture signature");
    type("Password", "Fixture password");
    fireEvent.click(screen.getByLabelText("Confirm"));
    cleanup();
    open();
    expect(screen.getByLabelText("Note")).toHaveValue("Example note");
    expect(screen.getByLabelText("Signature")).toHaveValue("");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(screen.getByLabelText("Confirm")).not.toBeChecked();
  });

  it("does not restore a named file input", () => {
    function showFile() {
      return render(
        <WriterProvider id="fixture-account">
          <KeptForm action="/api/example-file" comesBack>
            <input aria-label="Example file" name="attachment" type="file" />
          </KeptForm>
        </WriterProvider>
      );
    }
    showFile();
    const input = screen.getByLabelText<HTMLInputElement>("Example file");
    Object.defineProperty(input, "value", {
      value: "C:\\fakepath\\example.txt",
    });
    fireEvent.input(input);
    cleanup();
    showFile();
    expect(screen.getByLabelText("Example file")).toHaveValue("");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each(["on", "disabled", undefined] as const)(
    "restores a private note with its available privacy choice (%s)",
    (privacy) => {
      open("one", false, "on");
      fireEvent.click(screen.getByLabelText("Private"));
      type("Note", "Example private note");
      cleanup();
      open("one", false, privacy);
      if (privacy === "on")
        expect(screen.getByLabelText("Private")).toBeChecked();
      expect(screen.getByLabelText("Note")).toHaveValue(
        privacy === "on" ? "Example private note" : ""
      );
    }
  );

  it("keeps a choice of Private made before any text", () => {
    open("one", false, "on");
    fireEvent.click(screen.getByLabelText("Private"));
    cleanup();
    open("one", false, "on");
    expect(screen.getByLabelText("Private")).toBeChecked();
    cleanup();
    open("one", false, "on");
    expect(screen.getByLabelText("Private")).toBeChecked();
    fireEvent.click(screen.getByLabelText("Private"));
    cleanup();
    open("one", false, "on");
    expect(screen.getByLabelText("Private")).not.toBeChecked();
  });

  function sendPrivateNote() {
    let finish!: (response: Response) => void;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValue(
        Response.json(
          { kind: "failed", message: "Review the note." },
          { status: 422 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);
    open("one", false, "on");
    fireEvent.click(screen.getByLabelText("Private"));
    type("Note", "First private note");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    cleanup();
    return { fetchMock, finish };
  }

  it.each([
    ["ok", 201, false],
    ["ok", 201, true],
    ["partial", 207, false],
    ["partial", 207, true],
  ] as const)(
    "keeps the privacy of newer text after %s (return after answer %s)",
    async (kind, status, laterReturn) => {
      const { finish, fetchMock } = sendPrivateNote();
      open("one", false, "on");
      type("Note", "More private text");
      if (laterReturn) cleanup();
      await act(async () =>
        finish(Response.json({ kind, message: "Example answer." }, { status }))
      );
      if (laterReturn) open("one", false, "on");
      expect(screen.getByLabelText("Note")).toHaveValue("More private text");
      expect(screen.getByLabelText("Private")).toBeChecked();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await screen.findByText("Review the note.");
      expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body)).toMatchObject({
        note: "More private text",
        private: "true",
      });
    }
  );

  it.each(["Use the current text", "Keep my text"])(
    "keeps the privacy of a note when choosing %s",
    (choice) => {
      open("one", false, "on");
      fireEvent.click(screen.getByLabelText("Private"));
      type("Note", "First private note");
      fireEvent.click(screen.getByLabelText("Choice"));
      cleanup();
      open("one", true, "on");
      fireEvent.click(screen.getByRole("button", { name: choice }));
      expect(screen.getByLabelText("Private")).toBeChecked();
      cleanup();
      open("one", true, "on");
      expect(screen.getByLabelText("Private")).toBeChecked();
    }
  );

  it.each([false, true])(
    "clears a late refused private note (return after answer %s)",
    async (laterReturn) => {
      const { finish } = sendPrivateNote();
      if (!laterReturn) open("one", false, "on");
      await act(async () =>
        finish(
          Response.json({ message: "Private note refused." }, { status: 403 })
        )
      );
      if (laterReturn) open("one", false, "on");
      expect(screen.getByRole("status")).toHaveTextContent(
        "The private note was not kept. Write it again."
      );
      expect(screen.getByLabelText("Note")).toHaveValue("");
      // The choice stays for the note written again.
      expect(screen.getByLabelText("Private")).toBeChecked();
    }
  );

  it.each([403, 422])(
    "keeps private typing after a late %s refusal",
    async (status) => {
      const { finish } = sendPrivateNote();
      open("one", false, "on");
      if (status === 403) type("Note", "More private text");
      await act(async () =>
        finish(Response.json({ message: "Review the note." }, { status }))
      );
      expect(
        screen.getByText(
          status === 403
            ? "The private note was not kept. Write it again."
            : "Review the note."
        )
      ).toHaveAttribute("role", "status");
      cleanup();
      open("one", false, "on");
      expect(screen.getByLabelText("Note")).toHaveValue(
        status === 403 ? "More private text" : "First private note"
      );
      expect(screen.getByLabelText("Private")).toBeChecked();
    }
  );

  it("keeps the choice on the open form when a private note is refused", async () => {
    open("one", false, "on");
    fireEvent.click(screen.getByLabelText("Private"));
    type("Note", "Example private note");
    answer(403, { message: "Send this again." });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The private note was not kept. Write it again."
    );
    expect(screen.getByLabelText("Note")).toHaveValue("");
    expect(screen.getByLabelText("Private")).toBeChecked();
  });

  it("asks for a fresh private note after the form is cleared", async () => {
    open("one", false, "on");
    fireEvent.click(screen.getByLabelText("Private"));
    type("Note", "Example private note");
    answer(403, { message: "Send this again." });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The private note was not kept. Write it again."
    );
    expect(screen.getByLabelText("Note")).toHaveValue("");
    cleanup();
    open("one", false, "on");
    expect(screen.getByLabelText("Note")).toHaveValue("");
    // The screen showed it ticked, so the next note starts that way too.
    expect(screen.getByLabelText("Private")).toBeChecked();
  });

  it("clears drafts on sign-out", () => {
    open();
    type("Note", "Example note");
    const { container } = render(<form action="/auth/logout" method="post" />);
    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    cleanup();
    open();
    expect(screen.getByLabelText("Note")).toHaveValue("");
  });

  it("keeps the next edit after a save in place", async () => {
    open("one", false, undefined, true);
    type("Note", "First words");
    const sent = answer(201, { kind: "ok" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved here")).toBeVisible();
    expect(JSON.parse(sent.mock.calls[0]?.[1].body)).toMatchObject({
      note: "First words",
      request: "request",
    });
    type("Title", "Next edit");
    cleanup();
    open("one", true, undefined, true);
    const field = screen.getByLabelText<HTMLInputElement>("Title");
    expect(field).toHaveValue("Next edit");
    expect(screen.getByLabelText("Note")).toHaveValue("Server note");
    expect(field.form && new FormData(field.form).get("request")).toHaveLength(
      36
    );
  });

  it.each([false, true])(
    "keeps later typing only on a form that stays usable (stay %s)",
    async (stay) => {
      open("one", false, undefined, stay);
      type("Note", "First words");
      let finish: (response: Response) => void = () => undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              finish = resolve;
            })
        )
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      type("Note", "Later words");
      finish(Response.json({ kind: "ok" }, { status: 201 }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "is not saved"
      );
      cleanup();
      open("one", false, undefined, stay);
      const note = screen.getByLabelText<HTMLTextAreaElement>("Note");
      expect(note).toHaveValue(stay ? "Later words" : "");
      const request = note.form && new FormData(note.form).get("request");
      if (stay) expect(request).toHaveLength(36);
      else expect(request).toBe("request");
    }
  );
});

describe("a late save on a form that shows a record", () => {
  it("does not put back the values the page was read with", async () => {
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((done) => {
          finish = done;
        })
    );
    vi.stubGlobal("fetch", fetchMock);
    const open = () =>
      render(
        <WriterProvider id="ana">
          <KeptForm action="/api/record" comesBack>
            <input aria-label="Name" defaultValue="Old" name="name" />
            <button type="submit">Send</button>
          </KeptForm>
        </WriterProvider>
      );
    const name = () => screen.getByLabelText<HTMLInputElement>("Name");
    open();
    fireEvent.input(name(), { target: { value: "New" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    // Read before the save, so the page still offers the old value.
    open();
    await act(async () =>
      finish(Response.json({ kind: "ok" }, { status: 201 }))
    );
    expect(name()).toHaveValue("New");
    expect(
      screen.getByRole("button", { name: "Read the page again" })
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("late answers to a page that was left", () => {
  function page(ui: React.ReactNode) {
    return render(<WriterProvider id="ana">{ui}</WriterProvider>);
  }
  const ask = () => {
    const finish: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            finish.push(done);
          })
      )
    );
    return (at: number, body: object, status: number) =>
      act(async () => finish[at]?.(Response.json(body, { status })));
  };
  const note = (value = "") =>
    page(
      <KeptForm action="/api/late" comesBack>
        <input aria-label="Words" defaultValue={value} name="words" />
        <button type="submit">Send</button>
      </KeptForm>
    );
  const words = () => screen.getByLabelText<HTMLInputElement>("Words");
  const write = (value: string) =>
    fireEvent.input(words(), { target: { value } });
  const press = () =>
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

  it("says on return what a part save said", async () => {
    const answerNow = ask();
    note();
    write("One");
    press();
    cleanup();
    await answerNow(0, { kind: "partial", message: "Only a draft." }, 207);
    note();
    expect(screen.getByRole("status")).toHaveTextContent("Only a draft.");
    expect(words()).toHaveValue("");
  });

  it("closes an older send with no answer when a later one is saved", async () => {
    const answerNow = ask();
    note();
    write("One");
    press();
    await answerNow(0, { kind: "failed" }, 502);
    write("Two");
    press();
    cleanup();
    await answerNow(1, { kind: "ok" }, 201);
    note();
    expect(screen.queryByText(NO_ANSWER_NOTE)).toBeNull();
  });

  it("keeps the mark of a later send with other words", async () => {
    const answerNow = ask();
    note();
    write("One");
    press();
    cleanup();
    note();
    write("Two");
    press();
    cleanup();
    await answerNow(1, { kind: "failed" }, 502);
    await answerNow(0, { kind: "ok" }, 201);
    note();
    expect(screen.getByText(NO_ANSWER_NOTE)).toBeVisible();
  });
});

describe("a late part save on a form that shows a record", () => {
  it.each([
    ["New", 2],
    ["Other", 1],
  ])(
    "asks which text to use only when the page shows other text (%s)",
    async (shown, sends) => {
      let finish!: (response: Response) => void;
      const fetchMock = vi.fn(
        () =>
          new Promise<Response>((done) => {
            finish = done;
          })
      );
      vi.stubGlobal("fetch", fetchMock);
      const open = (shown: string) =>
        render(
          <WriterProvider id="ana">
            <KeptForm action="/api/part" comesBack keep="reason">
              <input aria-label="Notes" defaultValue={shown} name="notes" />
              <input aria-label="Reason" name="reason" />
              <button type="submit">Send</button>
            </KeptForm>
          </WriterProvider>
        );
      const type = (label: string, value: string) =>
        fireEvent.input(screen.getByLabelText(label), { target: { value } });
      open("Old");
      type("Notes", "New");
      type("Reason", "Because");
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      cleanup();
      // Read after the save, the page shows what was sent, or a colleague's text.
      open(shown);
      await act(async () =>
        finish(
          Response.json(
            { kind: "partial", message: "Only part was saved." },
            { status: 207 }
          )
        )
      );
      expect(screen.getByLabelText("Notes")).toHaveValue("New");
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(fetchMock).toHaveBeenCalledTimes(sends);
    }
  );
});

describe("a late answer while another form is in use", () => {
  it("does not take the focus", async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            finish = done;
          })
      )
    );
    const open = () =>
      render(
        <WriterProvider id="ana">
          <KeptForm action="/api/record" comesBack>
            <input aria-label="Name" name="name" />
            <button type="submit">Send</button>
          </KeptForm>
          <KeptForm action="/api/other">
            <input aria-label="Other" name="other" />
          </KeptForm>
        </WriterProvider>
      );
    open();
    fireEvent.input(screen.getByLabelText("Name"), {
      target: { value: "New" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    cleanup();
    open();
    screen.getByLabelText("Other").focus();
    await act(async () =>
      finish(Response.json({ kind: "ok" }, { status: 201 }))
    );
    expect(
      screen.getByRole("button", { name: "Read the page again" })
    ).toBeVisible();
    expect(screen.getByLabelText("Other")).toHaveFocus();
  });
});
