import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { useActionState } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pageAccountRefusal } from "@/lib/page-account";

const OTHER_RE = /Ben Example is signed in now/u;
const RELOAD_RE = /reload the page/u;
const OWN_ACCOUNT_RE = / account=\{(?:gate\.account|session\.userId)\}/u;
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

/** A page read for `account`, in a layout read for the same person or for `layout`. */
function page(
  account: string | undefined,
  answer: (data: FormData) => State,
  layout = account ?? "ana"
) {
  return (
    <Frame layout={layout}>
      <kit.PageAccountProvider account={account}>
        <Note answer={answer} />
      </kit.PageAccountProvider>
    </Frame>
  );
}

function Frame({ children, layout }: { children: ReactNode; layout: string }) {
  return (
    <kit.LayoutAccountProvider account={layout}>
      {children}
    </kit.LayoutAccountProvider>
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

  const named = (answer: { mock: { calls: [FormData][] } }) =>
    answer.mock.calls.map(([data]) => data.get("page_account"));

  it.each([
    ["the page", page.bind(null, "ben"), "ana"],
    ["the layout", page.bind(null, "ana"), "ben"],
    ["both", page.bind(null, "ben"), "ben"],
  ])(
    "names nobody once %s was read for another person, until a reload",
    async (_what, other, layout) => {
      const answer = vi.fn((_data: FormData) => IDLE);
      const { rerender } = render(page("ana", answer));
      await send("one");
      rerender(other(answer, layout));
      await send("two");
      // The first person is back, on a page and in a layout of their own.
      rerender(page("ana", answer));
      await send("three");
      expect(named(answer)).toEqual(["ana", "", ""]);
    }
  );

  it("keeps to it on the next page that is opened", async () => {
    const answer = vi.fn((_data: FormData) => IDLE);
    const { unmount } = render(page("ana", answer));
    unmount();
    render(page("ben", answer, "ana")).unmount();
    render(page("ana", answer));
    await send("one");
    expect(named(answer)).toEqual([""]);
  });

  it("names nobody on a page that does not say whom it was read for", async () => {
    const answer = vi.fn((_data: FormData) => IDLE);
    render(page(undefined, answer));
    await send("one");
    expect(named(answer)).toEqual([""]);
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

describe("pages with a form", () => {
  const src = path.resolve(import.meta.dirname, "..");
  const IMPORT_RE = /(?:from|import)\s*\(?\s*"([^"]+)"/gu;
  const BODY_RE = /<(?:Wide)?OrganisationPage\b[^>]*>/gu;

  function resolve(from: string, name: string): string | undefined {
    if (!(name.startsWith("@/") || name.startsWith("."))) return;
    const base = name.startsWith("@/")
      ? path.join(src, name.slice(2))
      : path.resolve(path.dirname(from), name);
    return [`${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx")].find(
      (file) => existsSync(file)
    );
  }

  /** Whether a file, or one that it imports, draws a form with a server action. */
  function drawsForm(file: string, seen = new Set<string>()): boolean {
    if (seen.has(file)) return false;
    seen.add(file);
    const code = readFileSync(file, "utf8");
    if (code.includes("<AccountForm")) return true;
    return [...code.matchAll(IMPORT_RE)].some(([, name = ""]) => {
      const next = resolve(file, name);
      return next !== undefined && drawsForm(next, seen);
    });
  }

  const pages = readdirSync(path.join(src, "app"), {
    recursive: true,
    encoding: "utf8",
  })
    .filter((file) => path.basename(file) === "page.tsx")
    .map((file) => path.join(src, "app", file))
    .filter((file) => drawsForm(file));

  it("are found", () => {
    expect(pages.length).toBeGreaterThan(30);
  });

  it.each(pages.map((file) => path.relative(src, file)))(
    "%s says whom it was read for",
    (file) => {
      const bodies = readFileSync(path.join(src, file), "utf8").match(BODY_RE);
      expect(bodies).not.toBeNull();
      for (const body of bodies ?? []) {
        expect(body).toMatch(OWN_ACCOUNT_RE);
      }
    }
  );
});
