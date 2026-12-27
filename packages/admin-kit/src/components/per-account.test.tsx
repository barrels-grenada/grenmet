import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  anotherIsSignedIn: vi.fn(),
  path: "/one",
  refresh: vi.fn(),
  reload: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ refresh: mocks.refresh }),
}));

const ANN = { id: "account-ann", name: "Ann" };
const BEN = { id: "account-ben", name: "Ben" };
const notes = () => screen.queryByLabelText<HTMLInputElement>("Notes");

/** A tab that was just loaded: nothing is remembered from the one before. */
async function openTab() {
  vi.resetModules();
  const { PerAccount } = await import("./per-account");
  return (account: typeof ANN) => (
    <PerAccount
      account={account}
      anotherIsSignedIn={mocks.anotherIsSignedIn}
      notYou="Sign in as yourself."
    >
      <input aria-label="Notes" />
    </PerAccount>
  );
}

beforeEach(() => {
  mocks.path = "/one";
  mocks.refresh.mockReset();
  mocks.reload.mockClear();
  vi.stubGlobal("location", { reload: mocks.reload });
  mocks.anotherIsSignedIn.mockReset().mockResolvedValue(false);
});

afterEach(() => vi.unstubAllGlobals());

it("keeps what was typed while the same person reads the page again", async () => {
  const page = await openTab();
  const { rerender } = render(page(ANN));
  fireEvent.change(notes() as HTMLInputElement, { target: { value: "Haze" } });
  rerender(page({ ...ANN }));
  expect(notes()?.value).toBe("Haze");
});

it("asks who goes on when another person's page arrives, also after leaving the layout", async () => {
  const page = await openTab();
  const { unmount } = render(page(ANN));
  unmount();
  const { rerender } = render(page(BEN));
  expect(notes()).toBeNull();
  const notice = screen.getByRole("alert");
  expect(notice.textContent).toContain("Ben is signed in now");
  expect(notice.textContent).toContain("Sign in as yourself.");
  expect(screen.getByRole("button", { name: "Go on as Ben" })).toBeTruthy();

  // The first person signed in again in another tab and comes back to this one.
  fireEvent.focus(window);
  expect(mocks.refresh).toHaveBeenCalledOnce();
  rerender(page(ANN));
  // What was read for Ben is still in the memory of the tab.
  expect(notes()).toBeNull();
  expect(mocks.reload).toHaveBeenCalledOnce();
});

it("loads again for the first person also in a layout that is new on the screen", async () => {
  const page = await openTab();
  render(page(ANN)).unmount();
  render(page(BEN)).unmount();
  render(page(ANN));
  expect(notes()).toBeNull();
  expect(mocks.reload).toHaveBeenCalledOnce();
});

it("asks nothing of the person who loads the page", async () => {
  render((await openTab())(ANN)).unmount();
  render((await openTab())(BEN));
  expect(notes()).toBeTruthy();
});

describe("a link inside the app, which keeps the layout", () => {
  /** Ann's tab, on another page after a link. */
  async function followLink() {
    const page = await openTab();
    const { rerender } = render(page(ANN));
    expect(mocks.anotherIsSignedIn).not.toHaveBeenCalled();
    mocks.path = "/two";
    rerender(page(ANN));
    await waitFor(() =>
      expect(mocks.anotherIsSignedIn).toHaveBeenCalledExactlyOnceWith(ANN.id)
    );
    return { arrive: () => rerender(page(BEN)) };
  }

  it("reads the layout again when another person is signed in by then, and asks", async () => {
    mocks.anotherIsSignedIn.mockResolvedValue(true);
    const { arrive } = await followLink();
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    arrive();
    expect(notes()).toBeNull();
    expect(screen.getByRole("button", { name: "Go on as Ben" })).toBeTruthy();
    expect(mocks.anotherIsSignedIn).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "typed",
      () =>
        fireEvent.input(notes() as HTMLInputElement, {
          target: { value: "Haze" },
        }),
    ],
    ["chosen", () => fireEvent.click(notes() as HTMLInputElement)],
  ])("keeps what was %s before a slow answer", async (_what, work) => {
    let answer: (changed: boolean) => void = () => undefined;
    mocks.anotherIsSignedIn.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await followLink();
    work();
    await act(async () => answer(true));
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(notes()).toBeTruthy();
  });

  it("is not put off by a press beside the controls", async () => {
    let answer: (changed: boolean) => void = () => undefined;
    mocks.anotherIsSignedIn.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await followLink();
    fireEvent.click(document.body);
    await act(async () => answer(true));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("takes no typing while the layout is read again", async () => {
    let arrived: () => void = () => undefined;
    mocks.refresh.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          arrived = resolve;
        })
    );
    mocks.anotherIsSignedIn.mockResolvedValue(true);
    await followLink();
    await waitFor(() => expect(notes()?.closest("[inert]")).toBeTruthy());
    await act(async () => arrived());
    expect(notes()?.closest("[inert]")).toBeNull();
  });

  it("leaves the page alone for the same person", async () => {
    await followLink();
    await Promise.resolve();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(notes()).toBeTruthy();
  });

  it("leaves the page alone when there is no answer", async () => {
    mocks.anotherIsSignedIn.mockRejectedValue(new TypeError("fetch failed"));
    await followLink();
    await Promise.resolve();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(notes()).toBeTruthy();
  });
});
