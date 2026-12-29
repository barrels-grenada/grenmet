import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const goTo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/next-page", async () => ({
  ...(await vi.importActual<typeof import("@/lib/next-page")>(
    "@/lib/next-page"
  )),
  goTo,
}));

import { SEND_AGAIN } from "@/lib/once";
import { detail, OFFICER } from "@/test/request-fixtures";
import { KeptForm } from "./kept-form";
import { RequestForms } from "./requests/request-forms";
import { WriterProvider } from "./writer";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NEW_TAB = /in a new tab$/u;
const UUID = /^[0-9a-f-]{36}$/u;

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

function drawNote() {
  render(
    <WriterProvider id={OFFICER}>
      <RequestForms
        api="/api/org/gaa/requests/req_1/change"
        choices={null}
        me={OFFICER}
        request={detail({ steps: ["note"] })}
      />
    </WriterProvider>
  );
  fireEvent.click(screen.getByText("Write an internal note"));
  const text = screen.getByLabelText("Note", { exact: false });
  fireEvent.input(text, { target: { value: "They phoned." } });
  return {
    text,
    button: screen.getByRole("button", { name: "Save the note" }),
  };
}

describe("KeptForm", () => {
  it("retries a note with the same key when the reply after saving is truncated", async () => {
    const saveNote = vi
      .fn<(_url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response('{"kind":', { status: 201 }))
      .mockResolvedValueOnce(Response.json({ kind: "ok" }, { status: 201 }));
    vi.stubGlobal("fetch", saveNote);
    goTo.mockClear();
    const { button, text } = drawNote();
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(SEND_AGAIN);
    expect(text).toHaveValue("They phoned.");
    fireEvent.click(button);
    await waitFor(() => expect(goTo).toHaveBeenCalled());
    expect(saveNote).toHaveBeenCalledTimes(2);
    const bodies = saveNote.mock.calls.map(([, init]) =>
      JSON.parse(String(init.body))
    );
    expect(bodies[0]).toMatchObject({
      change: "note",
      opened_at: expect.any(String),
      request: expect.stringMatching(UUID),
      text: "They phoned.",
    });
    expect(bodies[1]).toEqual(bodies[0]);
  });

  it("keeps an expired note and directs the writer to history", async () => {
    const opened = new Date("2027-01-01T12:00:00Z");
    vi.useFakeTimers({ now: opened, toFake: ["Date"] });
    try {
      const fetchMock = answer(502, { kind: "unsure", message: UNSURE });
      const { button, text } = drawNote();
      fireEvent.click(button);
      expect(await screen.findByRole("alert")).toHaveTextContent(SEND_AGAIN);
      vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
      fireEvent.click(button);
      expect(await screen.findByRole("alert")).toHaveTextContent("notes first");
      expect(screen.getByRole("link", { name: NEW_TAB })).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(text).toHaveValue("They phoned.");
    } finally {
      vi.useRealTimers();
    }
  });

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
    finish(Response.json({ kind: "ok", to: "/gaa/budget" }));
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
