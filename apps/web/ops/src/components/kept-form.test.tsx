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
import { KeptForm } from "./kept-form";
import { WriterProvider } from "./writer";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
  it("retries a note with the same key when the reply after saving is truncated", async () => {
    const notes = new Map<string, string>();
    const saveNote = vi.fn((_url: string, init: RequestInit) => {
      const { request, text } = JSON.parse(String(init.body));
      const first = !notes.has(request);
      notes.set(request, text);
      return Promise.resolve(
        first
          ? new Response('{"kind":', { status: 201 })
          : Response.json({ kind: "ok" }, { status: 201 })
      );
    });
    vi.stubGlobal("fetch", saveNote);
    goTo.mockClear();
    render(
      <KeptForm action="/api/org/gaa/requests/req_1/change" once="note-key">
        <input name="change" type="hidden" value="note" />
        <textarea aria-label="Note" name="text" />
        <button type="submit">Save the note</button>
      </KeptForm>
    );
    const text = screen.getByLabelText("Note");
    fireEvent.input(text, { target: { value: "They phoned." } });
    const button = screen.getByRole("button", { name: "Save the note" });
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(SEND_AGAIN);
    expect(text).toHaveValue("They phoned.");
    fireEvent.click(button);
    await waitFor(() => expect(goTo).toHaveBeenCalled());
    expect(saveNote).toHaveBeenCalledTimes(2);
    expect([...notes]).toEqual([["note-key", "They phoned."]]);
  });

  it("sends the person to look first when it may be saved", async () => {
    const field = draw();
    answer(502, { kind: "unsure", message: UNSURE });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(UNSURE);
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
      "Another form on this page"
    );
    fireEvent.click(save);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(save.closest("[inert]")).not.toBeNull();
    expect(goTo).not.toHaveBeenCalled();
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
