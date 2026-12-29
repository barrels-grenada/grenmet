// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { leaveApp, replaceAddress, useBackStep } from "./back-step";

const depth = () => window.history.state?.pwaStep ?? 0;
/** jsdom moves through the history, and the steps settle, on timers. */
const settled = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));

function Screen({
  children,
  name,
  refuse = false,
}: {
  readonly children?: React.ReactNode;
  readonly name: string;
  readonly refuse?: boolean;
}) {
  const [open, setOpen] = useState(false);
  useBackStep(open, () => {
    if (!refuse) {
      setOpen(false);
    }
  });
  return (
    <>
      <button onClick={() => setOpen(!open)} type="button">
        {name} {open ? "open" : "closed"}
      </button>
      {children}
    </>
  );
}

const press = async (name: string) => {
  act(() => screen.getByRole("button", { name }).click());
  await settled();
};
const back = async () => {
  window.history.back();
  await settled();
};

beforeEach(() => {
  window.history.pushState(null, "");
});
afterEach(async () => {
  cleanup();
  await settled();
});

describe("useBackStep", () => {
  it("closes the newest open screen first, one for each Back", async () => {
    render(
      <Screen name="tab">
        <Screen name="sheet" />
      </Screen>
    );
    await press("tab closed");
    await press("sheet closed");
    expect(depth()).toBe(2);
    await back();
    screen.getByText("sheet closed");
    screen.getByText("tab open");
    await back();
    screen.getByText("tab closed");
    expect(depth()).toBe(0);
  });

  it("takes its entry off when the screen's own button closes it", async () => {
    render(<Screen name="tab" />);
    await press("tab closed");
    await press("tab open");
    expect(depth()).toBe(0);
    await press("tab closed");
    expect(depth()).toBe(1);
  });

  it("stays when the screen refuses to close, and Back asks it again", async () => {
    render(<Screen name="sale" refuse />);
    await press("sale closed");
    await back();
    screen.getByText("sale open");
    expect(depth()).toBe(1);
  });

  it("does not add an entry when one screen replaces another", async () => {
    const push = vi.spyOn(window.history, "pushState");
    function Two() {
      const [tab, setTab] = useState("a");
      return (
        <>
          <button onClick={() => setTab(tab === "a" ? "b" : "a")} type="button">
            swap
          </button>
          {tab === "a" ? <Open key="a" /> : <Open key="b" />}
        </>
      );
    }
    function Open() {
      useBackStep(true, () => undefined);
      return null;
    }
    render(<Two />);
    await settled();
    await press("swap");
    expect(push).toHaveBeenCalledTimes(1);
    expect(depth()).toBe(1);
    push.mockRestore();
  });

  it("pauses Back while leaving and settles again on return", async () => {
    const navigate = vi.fn();
    render(<Screen name="tab" />);
    await press("tab closed");
    act(() => screen.getByRole("button", { name: "tab open" }).click());
    leaveApp("/next", navigate);
    expect(navigate).toHaveBeenCalledWith("/next");
    await settled();
    expect(depth()).toBe(1);

    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true })
    );
    await settled();
    expect(depth()).toBe(0);
    await press("tab closed");
    expect(depth()).toBe(1);
  });

  it("drops entries a reload left behind, and undoes Forward", async () => {
    window.history.pushState({ pwaStep: 1 }, "");
    render(<Screen name="tab" />);
    await settled();
    expect(depth()).toBe(0);
    window.history.forward();
    await settled();
    expect(depth()).toBe(0);
    screen.getByText("tab closed");
  });
});

describe("replaceAddress", () => {
  const CLEAN = "/";
  afterEach(() => window.history.replaceState(null, "", CLEAN));

  it("keeps the mark of Next.js, and nothing that can hold the code", () => {
    window.history.replaceState(
      { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: { search: "?code=c" } },
      "",
      "/?code=c"
    );
    const entries = window.history.length;
    replaceAddress(CLEAN);
    expect(window.location.search).toBe("");
    expect(window.history.state).toEqual({ __NA: true });
    expect(window.history.length).toBe(entries);
  });

  it("marks nothing where Next.js has not", () => {
    window.history.replaceState({ other: 1 }, "", "/?code=c");
    replaceAddress(CLEAN);
    expect(window.history.state).toBeNull();
  });
});
