import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import { WriterProvider } from "@/components/writer";
import { dropAllWords } from "@/lib/kept-words";

const SENDING = /still being sent/u;
const KEPT_NOTICE = /What you filled in was kept/u;
const SAVED_NOTICE = /Saved\. Another form/u;

afterEach(() => {
  cleanup();
  dropAllWords();
  vi.unstubAllGlobals();
});

function open(seen: string, comesBack = true, firstNote = "") {
  return render(
    <WriterProvider id="example-account">
      <SafetyForm
        action="/api/example"
        comesBack={comesBack}
        once={seen}
        seen={seen}
      >
        <textarea
          aria-label="First note"
          defaultValue={firstNote}
          name="note"
        />
        <input name="action" type="hidden" value="one" />
        <SafetySubmit name="change" value="save">
          Save first
        </SafetySubmit>
      </SafetyForm>
      <SafetyForm action="/api/example" once={seen} seen={seen}>
        <textarea aria-label="Second note" name="note" />
        <input name="action" type="hidden" value="two" />
      </SafetyForm>
    </WriterProvider>
  );
}

function type(label: string, value: string) {
  fireEvent.input(screen.getByLabelText(label), { target: { value } });
}

it("restores a single safety action and clears it when saved", async () => {
  open("page-one");
  type("First note", "Example first note");
  cleanup();
  open("page-two");
  expect(screen.getByLabelText("First note")).toHaveValue("Example first note");
  expect(screen.getByLabelText("Second note")).toHaveValue("");
  expect(screen.getByText(KEPT_NOTICE)).toBeVisible();
  type("Second note", "Example second note");
  const fetchMock = vi
    .fn()
    .mockResolvedValue(Response.json({ to: "/example" }, { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  fireEvent.click(screen.getByRole("button", { name: "Save first" }));
  expect(await screen.findByText(SAVED_NOTICE)).toBeVisible();
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toMatchObject({
    action: "one",
    change: "save",
    note: "Example first note",
    request: "page-one",
    seen: "page-two",
  });
  cleanup();
  open("page-three");
  expect(screen.getByLabelText("First note")).toHaveValue("");
  expect(screen.getByLabelText("Second note")).toHaveValue(
    "Example second note"
  );
});

it("leaves an opted-out safety form to its own field state", () => {
  open("page-one", false);
  type("First note", "Example note");
  cleanup();
  open("page-two", false);
  expect(screen.getByLabelText("First note")).toHaveValue("");
});

it("asks which safety note to send and uses the current seen value", async () => {
  open("page-one");
  type("First note", "My safety note");
  cleanup();
  open("page-two", true, "Current safety note");
  expect(screen.getByRole("term")).toHaveTextContent("First note");
  expect(screen.getByRole("definition")).toHaveTextContent(
    "Current safety note"
  );
  const sent = vi
    .fn()
    .mockResolvedValue(
      Response.json({ message: "Example response." }, { status: 422 })
    );
  vi.stubGlobal("fetch", sent);
  const save = screen.getByRole("button", { name: "Save first" });
  fireEvent.click(save);
  expect(sent).not.toHaveBeenCalled();
  expect(document.activeElement).toHaveTextContent(
    "Choose which text to use before sending."
  );
  fireEvent.click(screen.getByRole("button", { name: "Keep my text" }));
  fireEvent.click(save);
  await screen.findByText("Example response.");
  expect(JSON.parse(sent.mock.calls[0]?.[1].body)).toMatchObject({
    note: "My safety note",
    seen: "page-two",
  });
});

it("shows a send awaiting an answer and clears the text when it is saved", async () => {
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
  open("first");
  type("First note", "An observation");
  fireEvent.click(screen.getByRole("button", { name: "Save first" }));
  cleanup();
  open("second");
  expect(screen.getByText(SENDING)).toBeVisible();
  expect(screen.getByLabelText("First note")).toHaveValue("An observation");
  resolve(Response.json({ to: "/example" }, { status: 201 }));
  await waitFor(() =>
    expect(screen.getByLabelText("First note")).toHaveValue("")
  );
  expect(screen.queryByText(KEPT_NOTICE)).toBeNull();
});

it("keeps the text and leave warning after a part save", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { kind: "partial", message: "The note was recorded." },
          { status: 207 }
        )
      )
  );
  open("first");
  type("First note", "An observation");
  fireEvent.click(screen.getByRole("button", { name: "Save first" }));
  await screen.findByText("The note was recorded.");
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  ).toBe(false);
  type("First note", "A later observation");
  cleanup();
  open("second");
  expect(screen.getByLabelText("First note")).toHaveValue(
    "A later observation"
  );
});

it("asks for a fresh page after a late save on a form that shows a record", async () => {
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
  const show = () =>
    render(
      <WriterProvider id="example-account">
        <SafetyForm action="/api/example" seen="print">
          <textarea aria-label="Note" name="note" />
          <SafetySubmit>Save</SafetySubmit>
        </SafetyForm>
      </WriterProvider>
    );
  show();
  type("Note", "Example note");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  cleanup();
  show();
  finish(Response.json({ to: "/example" }, { status: 201 }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Read the page again before you change this."
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(fetch).toHaveBeenCalledOnce();
});
