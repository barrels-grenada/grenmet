import { act, fireEvent, render, screen } from "@testing-library/react";
import type { FormEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkSignIn, SIGN_IN_OPEN_EVENT } from "../lib/session-lock";
import { SignInWatch } from "./sign-in-watch";

const MINUTE = 60;
const api =
  vi.fn<(body: Record<string, unknown>) => Promise<Response> | Response>();
const open = (locks: number, ends = 600 * MINUTE) =>
  Response.json({
    ends_in_seconds: ends,
    locks_in_seconds: locks,
    status: "open",
  });
const locked = (fields: object = { password: true }) =>
  Response.json({ status: "locked", ...fields });

const noLock = () => Response.json({ detail: "Not Found" }, { status: 404 });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-04T12:00:00Z") });
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  api.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) =>
      Promise.resolve(api(JSON.parse(String(init.body))))
    )
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wait = (seconds: number) =>
  act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

async function show(coverOthers?: boolean) {
  render(
    <>
      <input aria-label="Remarks" defaultValue="typed words" />
      <SignInWatch
        account="a1"
        coverOthers={coverOthers}
        name="Ada"
        signOut={{ action: "/auth/logout" }}
      />
    </>
  );
  await wait(1);
}

const typed = () => api.mock.calls.filter(([body]) => body.active === true);

describe("before it locks", () => {
  it("says nothing and asks nothing more while there is time", async () => {
    api.mockImplementation(() => open(60 * MINUTE));
    await show();
    await wait(30 * MINUTE);
    expect(screen.queryByRole("status")).toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("warns, and Stay signed in counts as activity", async () => {
    api.mockImplementation((body) =>
      open(body.active ? 60 * MINUTE : 4 * MINUTE)
    );
    await show();
    expect(screen.getByRole("status")).toHaveTextContent(
      "This page locks in about 4 minutes"
    );
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await wait(1);
    expect(screen.queryByRole("status")).toBeNull();
    expect(typed()[0]?.[0]).toMatchObject({ account: "a1", action: "state" });
  });

  it("counts typing, at most once in five minutes", async () => {
    api.mockImplementation(() => open(60 * MINUTE));
    await show();
    for (let second = 0; second < 240; second += 10) {
      fireEvent.keyDown(screen.getByLabelText("Remarks"), { key: "a" });
      await wait(10);
    }
    expect(typed()).toHaveLength(1);
    await wait(2 * MINUTE);
    fireEvent.keyDown(screen.getByLabelText("Remarks"), { key: "a" });
    expect(typed()).toHaveLength(2);
  });

  it("warns before the whole sign-in ends, without an offer to stay", async () => {
    api.mockImplementation(() => open(60 * MINUTE, 9 * MINUTE));
    await show();
    expect(screen.getByRole("status")).toHaveTextContent(
      "You need to sign in again at"
    );
    expect(screen.queryByRole("button", { name: "Stay signed in" })).toBeNull();
  });
});

describe("once it is locked", () => {
  it("covers the page, keeps what was typed, and the password opens it", async () => {
    api.mockImplementation((body) =>
      body.action === "unlock" ? open(60 * MINUTE) : locked()
    );
    await show();
    const dialog = screen.getByRole("dialog", { name: "Locked" });
    expect(dialog).toHaveTextContent("What you typed is still here");
    expect(document.body).toHaveClass("print:invisible");
    fireEvent.change(screen.getByLabelText("Your password"), {
      target: { value: "secret words" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await wait(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body).not.toHaveClass("print:invisible");
    expect(screen.getByLabelText("Remarks")).toHaveValue("typed words");
    expect(api).toHaveBeenCalledWith({
      account: "a1",
      action: "unlock",
      password: "secret words",
    });
  });

  it("opens in an older browser too, which has no AbortSignal.timeout", async () => {
    vi.stubGlobal(
      "AbortSignal",
      Object.assign(() => undefined, { timeout: undefined })
    );
    api.mockImplementation((body) =>
      body.action === "unlock" ? open(60 * MINUTE) : locked()
    );
    await show();
    fireEvent.change(screen.getByLabelText("Your password"), {
      target: { value: "secret words" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await wait(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says why a password was refused, and empties the field", async () => {
    api.mockImplementation((body) =>
      body.action === "unlock"
        ? Response.json({ detail: "That did not match." }, { status: 400 })
        : locked()
    );
    await show();
    const field = screen.getByLabelText("Your password");
    fireEvent.change(field, { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await wait(1);
    expect(screen.getByRole("alert")).toHaveTextContent("That did not match.");
    expect(field).toHaveValue("");
  });

  it("offers the passkey first", async () => {
    api.mockImplementation(() => locked({ passkey: true, password: true }));
    await show();
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names[0]).toBe("Unlock with your passkey");
    expect(screen.getByLabelText("Or use your password")).toBeVisible();
  });

  it("tells the page when it is open again", async () => {
    const told = vi.fn();
    window.addEventListener(SIGN_IN_OPEN_EVENT, told);
    api.mockImplementationOnce(() => locked());
    api.mockImplementation(() => open(60 * MINUTE));
    await show();
    expect(told).not.toHaveBeenCalled();
    await wait(16);
    expect(told).toHaveBeenCalledTimes(1);
    window.removeEventListener(SIGN_IN_OPEN_EVENT, told);
  });

  it("opens by itself when it was unlocked in another tab", async () => {
    api.mockImplementationOnce(() => locked());
    api.mockImplementation(() => open(60 * MINUTE));
    await show();
    expect(screen.getByRole("dialog")).toBeVisible();
    await wait(16);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not count typing on the cover as activity", async () => {
    api.mockImplementation(() => locked());
    await show();
    fireEvent.keyDown(screen.getByLabelText("Your password"), { key: "a" });
    await wait(1);
    expect(typed()).toHaveLength(0);
  });

  it("lets no press through to the page behind, nor a key pressed on the cover", async () => {
    api.mockImplementation(() => locked());
    const page = vi.fn();
    const events = ["click", "keydown"] as const;
    for (const name of events) document.addEventListener(name, page);
    await show();

    fireEvent.click(screen.getByLabelText("Remarks"));
    fireEvent.keyDown(screen.getByLabelText("Remarks"), { key: "Enter" });
    fireEvent.keyDown(document.body, { ctrlKey: true, key: "k" });
    fireEvent.keyDown(screen.getByLabelText("Your password"), {
      key: "Escape",
    });

    for (const name of events) document.removeEventListener(name, page);
    expect(page).not.toHaveBeenCalled();
  });

  it("keeps the first key after the hour from the page", async () => {
    api.mockImplementationOnce(() => open(60 * MINUTE));
    api.mockImplementation(() => new Response("", { status: 503 }));
    await show();
    vi.setSystemTime(Date.now() + 61 * MINUTE * 1000);
    const page = vi.fn();
    document.addEventListener("keydown", page);
    fireEvent.keyDown(document.body, { key: "Escape" });
    document.removeEventListener("keydown", page);
    expect(page).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("lets somebody else sign out and in", async () => {
    api.mockImplementation(() => locked());
    await show();
    const button = screen.getByRole("button", {
      name: "Sign out and sign in as yourself",
    });
    expect(button.closest("form")).toHaveAttribute("action", "/auth/logout");
    expect(button.closest("form")).toHaveAttribute("method", "post");
  });

  it("covers an unattended page also when the server cannot be reached", async () => {
    api.mockImplementationOnce(() => open(6 * MINUTE));
    api.mockImplementation(() => new Response("", { status: 503 }));
    await show();
    await wait(7 * MINUTE);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("covers a page at the first key after it was left", async () => {
    api.mockImplementationOnce(() => open(60 * MINUTE));
    api.mockImplementation(() => locked());
    await show();
    vi.setSystemTime(Date.now() + 61 * MINUTE * 1000);
    fireEvent.keyDown(screen.getByLabelText("Remarks"), { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
    expect(typed()).toHaveLength(0);
  });

  it("looks at once when a call of the page was refused", async () => {
    expect(checkSignIn()).toBe(false);
    api.mockImplementationOnce(() => open(60 * MINUTE));
    api.mockImplementation(() => locked());
    await show();
    expect(checkSignIn()).toBe(true);
    await wait(1);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("leaves the page to who is typing on it without a connection", async () => {
    api.mockImplementationOnce(() => open(6 * MINUTE));
    api.mockImplementation(() => new Response("", { status: 503 }));
    await show();
    await wait(5 * MINUTE);
    fireEvent.keyDown(screen.getByLabelText("Remarks"), { key: "a" });
    await wait(2 * MINUTE);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("without an answer from the server", () => {
  const down = () => new Response("", { status: 503 });
  const type = () =>
    fireEvent.keyDown(screen.getByLabelText("Remarks"), { key: "a" });

  it("covers a page that was typed on just before the lock, once it is left", async () => {
    api.mockImplementationOnce(() => open(60 * MINUTE));
    api.mockImplementation(down);
    await show();
    await wait(58 * MINUTE);
    type();
    await wait(59 * MINUTE);
    expect(screen.queryByRole("dialog")).toBeNull();
    await wait(2 * MINUTE);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("covers a page that never had an answer, an hour after the last key", async () => {
    api.mockImplementation(down);
    await show();
    await wait(30 * MINUTE);
    type();
    await wait(59 * MINUTE);
    expect(screen.queryByRole("dialog")).toBeNull();
    await wait(2 * MINUTE);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("covers it an hour after it was opened when nobody was there", async () => {
    api.mockImplementation(down);
    await show();
    await wait(59 * MINUTE);
    expect(screen.queryByRole("dialog")).toBeNull();
    await wait(2 * MINUTE);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("covers it when the sign-in ends, also for somebody at work", async () => {
    api.mockImplementationOnce(() => open(60 * MINUTE, 90 * MINUTE));
    api.mockImplementation(down);
    await show();
    for (let minutes = 0; minutes < 91; minutes += 4) {
      type();
      await wait(4 * MINUTE);
    }
    expect(screen.getByRole("dialog", { name: "Sign in again" })).toBeVisible();
  });
});

describe("answers that overtake each other", () => {
  /** Answers by hand, in the order that the test wants. */
  function byHand() {
    const waiting: ((answer: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => waiting.push(resolve)))
    );
    return async (question: number, answer: Response) => {
      waiting[question]?.(answer);
      await wait(1);
    };
  }

  it("an older open does not take the lock away", async () => {
    const answer = byHand();
    await show();
    fireEvent.focus(window);
    await answer(1, locked());
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
    await answer(0, open(60 * MINUTE));
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("a question from before the unlock does not lock the page again", async () => {
    const answer = byHand();
    await show();
    await answer(0, locked());
    fireEvent.change(screen.getByLabelText("Your password"), {
      target: { value: "secret words" },
    });
    fireEvent.focus(window);
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await answer(2, open(60 * MINUTE));
    expect(screen.queryByRole("dialog")).toBeNull();
    await answer(1, locked());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("while the API has no lock yet", () => {
  it("never covers the page, and asks again until there is one", async () => {
    api.mockImplementation(() => noLock());
    await show();
    await wait(130 * MINUTE);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();

    api.mockImplementation(() => locked());
    await wait(2 * MINUTE);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("lets a refused call go to sign-in, as before", async () => {
    api.mockImplementation(() => noLock());
    await show();
    expect(checkSignIn()).toBe(false);
  });

  it("opens no page that is covered already", async () => {
    api.mockImplementationOnce(() => locked());
    api.mockImplementation(() => noLock());
    await show();
    await wait(2 * MINUTE);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Your password"), {
      target: { value: "secret words" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await wait(1);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "cannot be unlocked just now"
    );
  });
});

describe("a form that is sent as the page locks", () => {
  const sent = vi.fn((event: FormEvent) => event.preventDefault());

  async function press(name = "Save") {
    sent.mockClear();
    render(
      <>
        <form id="held" onSubmit={sent}>
          <input aria-label="Remarks" defaultValue="typed words" />
          <button type="submit">Save</button>
        </form>
        <form action="/auth/logout" onSubmit={sent}>
          <button type="submit">Leave</button>
        </form>
        <SignInWatch
          account="a1"
          name="Ada"
          signOut={{ action: "/auth/logout" }}
        />
      </>
    );
    await wait(1);
    fireEvent.click(screen.getByRole("button", { name }));
    const atOnce = sent.mock.calls.length;
    await wait(1);
    return { after: sent.mock.calls.length, atOnce };
  }

  it("goes at once while there is time", async () => {
    api.mockImplementation(() => open(60 * MINUTE));
    expect(await press()).toEqual({ after: 1, atOnce: 1 });
  });

  it("waits for the server near the lock, and then goes once", async () => {
    api.mockImplementation((body) =>
      open(body.active ? 60 * MINUTE : 2 * MINUTE)
    );
    expect(await press()).toEqual({ after: 1, atOnce: 0 });
  });

  it("stays on the page, with what was typed, when it is locked", async () => {
    api.mockImplementationOnce(() => open(5));
    api.mockImplementation(() => locked());
    expect(await press()).toEqual({ after: 0, atOnce: 0 });
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
    expect(screen.getByLabelText("Remarks")).toHaveValue("typed words");
  });

  it("stays when the sign-in has only seconds left", async () => {
    api.mockImplementation(() => open(60 * MINUTE, 6));
    expect(await press()).toEqual({ after: 0, atOnce: 0 });
    expect(screen.getByRole("dialog", { name: "Sign in again" })).toBeVisible();
  });

  it("sends nothing from behind the cover, and the cover's own forms still go", async () => {
    api.mockImplementation(() => locked());
    expect(await press()).toEqual({ after: 0, atOnce: 0 });
    const sent = vi.fn((event: Event) => event.preventDefault());
    document.addEventListener("submit", sent);
    fireEvent.submit(
      screen.getByRole("button", { name: "Unlock" }).closest("form") as Element
    );
    document.removeEventListener("submit", sent);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("stays, and says so, when the server does not answer; then it can go", async () => {
    api.mockImplementationOnce(() => open(2 * MINUTE));
    api.mockImplementation(() =>
      Promise.reject(new TypeError("no connection"))
    );
    expect(await press()).toEqual({ after: 0, atOnce: 0 });
    expect(screen.getByRole("alert")).toHaveTextContent("Not sent");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Remarks")).toHaveValue("typed words");

    api.mockImplementation(() => open(60 * MINUTE));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await wait(1);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["no times", { status: "open" }],
    ["no end", { locks_in_seconds: 3600, status: "open" }],
    ["nothing at all", {}],
  ])("stays when the answer cannot be read: %s", async (_what, body) => {
    api.mockImplementationOnce(() => open(2 * MINUTE));
    api.mockImplementation(() => Response.json(body));
    expect(await press()).toEqual({ after: 0, atOnce: 0 });
    expect(screen.getByRole("alert")).toHaveTextContent("Not sent");
    // The last time that was known still holds.
    await wait(3 * MINUTE);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
  });

  it("stays when it was changed while it waited, and can be sent again", async () => {
    api.mockImplementationOnce(() => open(2 * MINUTE));
    api.mockImplementation(async () => {
      fireEvent.change(screen.getByLabelText("Remarks"), {
        target: { value: "other words" },
      });
      return await open(60 * MINUTE);
    });
    expect(await press()).toEqual({ after: 0, atOnce: 0 });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "something in it changed"
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await wait(1);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sees a change in a field that stands outside its form", async () => {
    const box = document.createElement("input");
    box.setAttribute("form", "held");
    document.body.append(box);
    api.mockImplementationOnce(() => open(2 * MINUTE));
    api.mockImplementation(() => {
      box.value = "METAR";
      return open(60 * MINUTE);
    });
    expect(await press()).toEqual({ after: 0, atOnce: 0 });
    box.remove();
  });

  /** Somebody was in another window, comes back and presses Save before the answer. */
  async function returnAndPress(answer: () => Promise<Response> | Response) {
    api.mockImplementation(() => open(60 * MINUTE));
    await press("Leave");
    sent.mockClear();
    api.mockClear();
    api.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          setTimeout(
            () => Promise.resolve(answer()).then(resolve, reject),
            500
          );
        })
    );
    fireEvent.focus(window);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const atOnce = sent.mock.calls.length;
    await wait(1);
    return { after: sent.mock.calls.length, atOnce };
  }

  it("stays when the sign-in ended while somebody was in another window", async () => {
    expect(
      await returnAndPress(() =>
        Response.json({ detail: "over" }, { status: 401 })
      )
    ).toEqual({ after: 0, atOnce: 0 });
    expect(screen.getByRole("dialog", { name: "Sign in again" })).toBeVisible();
    expect(screen.getByLabelText("Remarks")).toHaveValue("typed words");
  });

  it.each([
    ["it is open", () => open(60 * MINUTE)],
    ["the API has no lock yet", noLock],
  ])(
    "goes once after a return when %s, and the next one at once",
    async (_what, answer) => {
      expect(await returnAndPress(answer)).toEqual({ after: 1, atOnce: 0 });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(sent).toHaveBeenCalledTimes(2);
    }
  );

  it("stays, and says so, when a return gets no answer", async () => {
    expect(
      await returnAndPress(() => Promise.reject(new TypeError("no connection")))
    ).toEqual({ after: 0, atOnce: 0 });
    expect(screen.getByRole("alert")).toHaveTextContent("Not sent");
    expect(screen.getByLabelText("Remarks")).toHaveValue("typed words");
  });

  it("goes when the API has no lock yet", async () => {
    api.mockImplementation(() => noLock());
    expect(await press()).toEqual({ after: 1, atOnce: 1 });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("goes when an API with a lock is replaced by one without", async () => {
    api.mockImplementationOnce(() => open(2 * MINUTE));
    api.mockImplementation(() => noLock());
    expect(await press()).toEqual({ after: 1, atOnce: 0 });
  });

  it("goes once when it is pressed again while it waits, whatever is known by then", async () => {
    api.mockImplementationOnce(() => open(2 * MINUTE));
    let answer: (response: Response) => void = () => undefined;
    api.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        })
    );
    // Another question is answered first: the page is not near the lock any more.
    api.mockImplementation(() => open(60 * MINUTE));
    expect(await press()).toEqual({ after: 0, atOnce: 0 });
    fireEvent.focus(window);
    await wait(1);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    answer(open(60 * MINUTE));
    await wait(1);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("never holds a sign-out", async () => {
    api.mockImplementation(() => open(2 * MINUTE));
    expect(await press("Leave")).toEqual({ after: 1, atOnce: 1 });
  });
});

describe("somebody else signed in, and comes to the open page of the first person", () => {
  it.each([
    [true, 1],
    [false, 0],
  ])("coverOthers %s", async (coverOthers, covers) => {
    api.mockImplementationOnce(() => open(60 * MINUTE));
    api.mockImplementation(() => Response.json({}, { status: 409 }));
    await show(coverOthers);
    fireEvent.focus(window);
    await wait(1);
    expect(screen.queryAllByRole("dialog")).toHaveLength(covers);
  });
});

describe("once the sign-in has ended", () => {
  it("keeps the page and offers a sign-in for the same person in a new tab", async () => {
    api.mockImplementationOnce(() =>
      Response.json({ detail: "over" }, { status: 401 })
    );
    api.mockImplementation(() => open(60 * MINUTE));
    await show();
    const link = screen.getByRole("link", {
      name: "Sign in again (opens a new tab)",
    });
    expect(link).toHaveAttribute("href", "/auth/start?account=a1");
    expect(link).toHaveAttribute("target", "_blank");
    fireEvent.focus(window);
    await wait(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Remarks")).toHaveValue("typed words");
  });

  it("stays covered when somebody else signed in", async () => {
    api.mockImplementationOnce(() => locked());
    api.mockImplementation(() => Response.json({}, { status: 409 }));
    await show();
    await wait(16);
    expect(
      screen.getByRole("dialog", { name: "Somebody else is signed in" })
    ).toHaveTextContent("ask Ada first");
    expect(screen.queryByLabelText("Your password")).toBeNull();
  });
});

describe("checking the sign-in on return", () => {
  const veil = () => screen.getByText("Checking your sign-in…");
  function visibility(hidden: boolean) {
    vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
    fireEvent(document, new Event("visibilitychange"));
  }
  function persisted() {
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
  }
  beforeEach(() => api.mockImplementation(() => open(60 * MINUTE)));
  afterEach(() => vi.restoreAllMocks());

  it("covers the viewport in the centred layout", async () => {
    await show(true);
    expect(veil()).toHaveClass("fixed", "inset-0", "m-0!", "max-w-none!");
  });

  it("shows the manual popover while hidden and keeps focus and words on return", async () => {
    const showPopover = vi.fn();
    const hidePopover = vi.fn();
    await show(true);
    Object.assign(veil(), { hidePopover, showPopover });
    const remarks = screen.getByLabelText("Remarks");
    remarks.focus();
    visibility(true);
    await wait(4);
    expect(veil()).toHaveAttribute("hidden");
    await wait(1);
    expect(veil()).not.toHaveAttribute("hidden");
    expect(veil()).toHaveAttribute("popover", "manual");
    expect(showPopover).toHaveBeenCalledOnce();
    api.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(open(60 * MINUTE)), 500);
        })
    );
    visibility(false);
    expect(veil()).not.toHaveAttribute("hidden");
    await wait(0.5);
    expect(veil()).toHaveAttribute("hidden");
    expect(hidePopover).toHaveBeenCalledOnce();
    expect(remarks).toHaveFocus();
    expect(remarks).toHaveValue("typed words");
  });

  it("shows at return if the hidden timer has not run", async () => {
    await show(true);
    visibility(true);
    vi.setSystemTime(Date.now() + 5000);
    visibility(false);
    expect(veil()).toBeVisible();
    expect(veil()).not.toHaveAttribute("popover");
    await wait(0);
    expect(veil()).not.toBeVisible();
  });

  it("keeps the veil for a new absence while a previous check finishes", async () => {
    await show(true);
    api.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(open(60 * MINUTE)), 7000);
        })
    );
    persisted();
    visibility(true);
    await wait(5);
    expect(veil()).toBeVisible();
    await wait(2);
    expect(veil()).toBeVisible();
    visibility(false);
    await wait(0);
    expect(veil()).not.toBeVisible();
  });

  it("holds Tab and Escape and leaves browser shortcuts available", async () => {
    await show(true);
    api.mockImplementationOnce(() => new Promise(() => undefined));
    const field = screen.getByLabelText("Remarks");
    const behind = vi.fn();
    field.addEventListener("keydown", behind);
    field.focus();
    persisted();
    expect(veil()).toBeVisible();
    for (const init of [
      { key: "Tab" },
      { key: "Tab", shiftKey: true },
      { key: "Escape" },
      { key: "r" },
    ]) {
      expect(fireEvent.keyDown(field, init)).toBe(false);
    }
    for (const init of [
      { key: "r", ctrlKey: true },
      { key: "r", metaKey: true },
      { key: "ArrowLeft", altKey: true },
      { key: "F5" },
    ]) {
      expect(fireEvent.keyDown(field, init)).toBe(true);
    }
    expect(field).toHaveFocus();
    expect(behind).not.toHaveBeenCalled();
  });

  it("keeps the checking cover in place until the modal opens", async () => {
    await show(true);
    const covers: boolean[] = [];
    vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(
      function (this: HTMLDialogElement) {
        covers.push(!veil().hasAttribute("hidden"));
        this.open = true;
      }
    );
    api.mockImplementationOnce(() => locked());
    persisted();
    await wait(0);
    expect(covers).toEqual([true]);
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
    expect(veil()).not.toBeVisible();
  });

  it.each(["absent", "throws"])(
    "shows the lock screen when the modal method is %s",
    async (method) => {
      await show(true);
      if (method === "throws") {
        vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(
          () => {
            throw new Error("Dialog unavailable");
          }
        );
      } else {
        Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }
      api.mockImplementationOnce(() => locked());
      persisted();
      await wait(0);
      const dialog = screen.getByRole("dialog", { name: "Locked" });
      expect(dialog).toBeVisible();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
      expect(veil()).not.toBeVisible();
    }
  );

  it("keeps a short look at another tab clear", async () => {
    await show(true);
    visibility(true);
    await wait(4);
    visibility(false);
    expect(veil()).not.toBeVisible();
    await wait(2);
    expect(veil()).not.toBeVisible();
  });

  it("checks a restored document immediately, with a three-second limit", async () => {
    await show(true);
    api.mockImplementationOnce(() => new Promise(() => undefined));
    persisted();
    expect(veil()).toBeVisible();
    fireEvent.focus(window);
    await wait(2.999);
    expect(veil()).toBeVisible();
    await wait(0.001);
    expect(veil()).not.toBeVisible();
  });

  it.each([
    ["none", () => noLock(), null],
    ["unknown", () => Response.error(), null],
    [
      "other",
      () => new Response(null, { status: 409 }),
      "Somebody else is signed in",
    ],
    ["ended", () => new Response(null, { status: 401 }), "Sign in again"],
    ["locked", () => locked(), "Locked"],
  ] as const)(
    "uses the existing page state for %s",
    async (_, response, heading) => {
      await show(true);
      api.mockImplementationOnce(response);
      persisted();
      expect(veil()).toBeVisible();
      await wait(0);
      expect(veil()).not.toBeVisible();
      if (heading)
        expect(screen.getByRole("dialog", { name: heading })).toBeVisible();
      else expect(screen.queryByRole("dialog")).toBeNull();
    }
  );

  it("uses the regular visibility check when the app handles account changes", async () => {
    await show(false);
    visibility(true);
    await wait(6);
    visibility(false);
    persisted();
    expect(screen.queryByText("Checking your sign-in…")).toBeNull();
    expect(api).toHaveBeenCalledTimes(2);
    await wait(0);
  });
});
