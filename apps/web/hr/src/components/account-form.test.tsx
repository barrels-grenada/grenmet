import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { useActionState } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NOT_SIGNED_IN, pageAccountRefusal } from "@/lib/page-account";

const OTHER_RE = /Ben Example is signed in now/u;
const ANOTHER_RE = /Somebody else is signed in now/u;
const LOAD_RE = /Load the page again/u;
const RELOAD_RE = /reload the page/u;
const OWN_ACCOUNT_RE = / account=\{(?:gate\.account|session\.userId)\}/u;
const BODY = / account=\{/u;
const WHOLE_RE =
  /^(?:<(?:(?:Wide)?OrganisationPage|PageAccountProvider) account=|gate\.page;|null;)/u;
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
  account: string | null,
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

  it("keeps what was typed and has the sign-in looked at when the page was locked", async () => {
    const looked = vi.fn();
    window.addEventListener("barrels:check-sign-in", looked);
    render(page("ana", () => ({ message: NOT_SIGNED_IN, status: "error" })));
    await send("long words");
    expect(screen.getByLabelText("Text")).toHaveValue("long words");
    expect(looked).toHaveBeenCalledOnce();
    window.removeEventListener("barrels:check-sign-in", looked);
  });

  const named = (answer: { mock: { calls: [FormData][] } }) =>
    answer.mock.calls.map(([data]) => data.get("page_account"));

  it("keeps an open page but names nobody once both were read for another person", async () => {
    const answer = vi.fn((_data: FormData) => IDLE);
    const { rerender } = render(page("ana", answer));
    await send("one");
    rerender(page("ben", answer));
    await send("two");
    // The first person is back, on a page and in a layout of their own.
    rerender(page("ana", answer));
    await send("three");
    expect(named(answer)).toEqual(["ana", "", ""]);
  });

  it.each([
    ["the page", "ben", "ana"],
    ["the layout", "ana", "ben"],
  ])(
    "shows nothing of a page when only %s was read for another person",
    (_what, account, layout) => {
      const { rerender } = render(page("ana", () => IDLE));
      rerender(page(account, () => IDLE, layout));
      expect(screen.queryByLabelText("Text")).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent(ANOTHER_RE);
      expect(screen.getByRole("button", { name: LOAD_RE })).toBeVisible();
      // Also when the first person is back on both, until the page is loaded again.
      rerender(page("ana", () => IDLE));
      expect(document.querySelector('input[name="page_account"]')).toHaveValue(
        ""
      );
    }
  );

  it("shows no page that is opened after another person was shown, until a reload", () => {
    render(page("ana", () => IDLE)).unmount();
    render(page("ben", () => IDLE, "ana")).unmount();
    render(page("ana", () => IDLE));
    expect(screen.queryByLabelText("Text")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(ANOTHER_RE);
  });

  it("counts the person of a page before any layout, such as the list of organisations", () => {
    render(
      <kit.PageAccountProvider account="ana">
        Organisations
      </kit.PageAccountProvider>
    ).unmount();
    render(page("ben", () => IDLE));
    expect(screen.queryByLabelText("Text")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(ANOTHER_RE);
  });

  it("names nobody on a page that does not say whom it was read for", async () => {
    const answer = vi.fn((_data: FormData) => IDLE);
    render(page(null, answer));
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

describe("pages", () => {
  const src = path.resolve(import.meta.dirname, "..");
  const IMPORT_RE = /(?:from|import)\s*\(?\s*"([^"]+)"/gu;
  const BODY_RE =
    /<(?:(?:Wide)?OrganisationPage|PageAccountProvider)\b[^>]*>/gu;
  /** The returns of the page itself, not of a function inside it. */
  const RETURN_RE = /^ {2,4}return\b\s*\(?\s*(.*)/gmu;
  /** They draw their own `main`: the list of organisations, with its body inside, and three without a record. */
  const OWN_MAIN = [
    "app/page.tsx",
    "app/auth/not-done/page.tsx",
    "app/auth/unlock/page.tsx",
    "app/signin/page.tsx",
  ];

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

  const all = readdirSync(path.join(src, "app"), {
    recursive: true,
    encoding: "utf8",
  })
    .filter((file) => path.basename(file) === "page.tsx")
    .map((file) => path.join(src, "app", file));
  const pages = all.filter((file) => BODY.test(readFileSync(file, "utf8")));
  const others = all.filter((file) => !pages.includes(file));

  it("are found, and every one that draws a form is among them", () => {
    expect(pages.length).toBeGreaterThan(50);
    expect(others.filter((file) => drawsForm(file))).toEqual([]);
  });

  it("are wrapped at every return", () => {
    const bare = all.flatMap((file) => {
      const name = path.relative(src, file);
      if (OWN_MAIN.includes(name)) return [];
      const [, code = ""] = readFileSync(file, "utf8").split("export default ");
      const [body = ""] = code.split("\n}\n");
      return [...body.matchAll(RETURN_RE)]
        .filter(([, start = ""]) => !WHOLE_RE.test(start))
        .map(([, start]) => `${name}: ${start}`);
    });
    expect(bare).toEqual([]);
    expect(pages.map((file) => path.relative(src, file))).toContain(
      "app/page.tsx"
    );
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
