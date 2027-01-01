import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import { WriterProvider } from "@/components/writer";
import { dropAllWords } from "@/lib/kept-words";

const KEPT_NOTICE = /What you filled in was kept/u;
const SAVED_NOTICE = /Saved\. Another form/u;

afterEach(() => {
  cleanup();
  dropAllWords();
  vi.unstubAllGlobals();
});

function open(seen: string, comesBack = true) {
  return render(
    <WriterProvider id="example-account">
      <SafetyForm
        action="/api/example"
        comesBack={comesBack}
        once={seen}
        seen={seen}
      >
        <textarea aria-label="First note" name="note" />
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
