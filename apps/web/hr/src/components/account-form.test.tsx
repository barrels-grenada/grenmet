import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useActionState } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pageAccountRefusal } from "@/lib/page-account";

const OTHER_RE = /Ben Example is signed in now/u;
const RELOAD_RE = /reload the page/u;
const FORM_RE = /<form\b(?:=>|[^>])*>/gu;

interface State {
  message: string;
  status: "idle" | "done" | "error";
}

const IDLE: State = { message: "", status: "idle" };
const BEN = { email: "ben@example.com", name: "Ben Example", userId: "ben" };

let kit: typeof import("./account-form");

/** A new tab for every test. */
beforeEach(async () => {
  vi.resetModules();
  kit = await import("./account-form");
});

function Note({ answer }: { answer: (data: FormData) => State }) {
  const [state, action] = useActionState<State, FormData>(
    async (_previous, data) => answer(data),
    IDLE
  );
  return (
    <kit.AccountForm action={action} aria-label="Note" state={state}>
      <input aria-label="Text" name="text" />
      <input aria-label="Code" autoComplete="one-time-code" name="code" />
      <button type="submit">Send</button>
      <p>{state.message}</p>
    </kit.AccountForm>
  );
}

function page(account: string, answer: (data: FormData) => State) {
  return (
    <kit.PageAccountProvider account={account}>
      <Note answer={answer} />
    </kit.PageAccountProvider>
  );
}

async function send(text: string) {
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  // The action and the reset that React does after it.
  await act(() => Promise.resolve());
}

describe("AccountForm", () => {
  it("names the account in the page that the server sends", () => {
    expect(renderToString(page("ana", () => IDLE))).toContain(
      '<input type="hidden" name="page_account" value="ana"/>'
    );
  });

  it("names nobody while the layout shows another person than the one who opened the tab", async () => {
    const answer = vi.fn((_data: FormData) => IDLE);
    const { rerender, unmount } = render(page("ana", answer));
    rerender(page("ben", answer));
    await send("one");
    unmount();
    render(page("ben", answer)).rerender(page("ana", answer));
    await send("two");
    expect(answer.mock.calls.map(([data]) => data.get("page_account"))).toEqual(
      ["", "ana"]
    );
  });

  it.each([
    ["the second person", BEN],
    ["the first person again", { ...BEN, name: "Ana", userId: "ana" }],
  ])(
    "asks for a reload and keeps the words then, for %s",
    async (_who, signedIn) => {
      const answer = (data: FormData): State => ({
        message: pageAccountRefusal(data, signedIn) ?? "",
        status: "error",
      });
      const { rerender } = render(page("ana", answer));
      rerender(page("ben", answer));
      await send("my words");
      expect(screen.getByText(RELOAD_RE)).toBeVisible();
      expect(screen.getByLabelText("Text")).toHaveValue("my words");
    }
  );

  it("keeps what was typed when another person is signed in", async () => {
    render(
      page("ana", (data) => ({
        message: pageAccountRefusal(data, BEN) ?? "",
        status: "error",
      }))
    );
    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "123456" },
    });
    await send("my words");
    expect(screen.getByText(OTHER_RE)).toBeVisible();
    expect(screen.getByLabelText("Text")).toHaveValue("my words");
    expect(screen.getByLabelText("Code")).toHaveValue("");
  });

  it("empties the form after it was sent", async () => {
    render(page("ana", () => ({ message: "Sent.", status: "done" })));
    await send("my words");
    expect(screen.getByLabelText("Text")).toHaveValue("");
  });
});

describe("forms with a server action", () => {
  // A plain post to the sign-out address.
  const SIGN_OUT = ["no-access.tsx"];

  it("are drawn with AccountForm", () => {
    const src = path.resolve(import.meta.dirname, "..");
    const plain = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
      .filter((file) =>
        (readFileSync(path.join(src, file), "utf8").match(FORM_RE) ?? []).some(
          (tag) => tag.includes("action=") && !tag.includes('method="get"')
        )
      )
      .map((file) => path.basename(file));
    expect(plain.sort()).toEqual(SIGN_OUT);
  });
});
