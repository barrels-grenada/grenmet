// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CountedWork } from "./shared-phone";
import {
  SignOutQuestion,
  StillSignedIn,
  WaitingWorkQuestion,
  workWords,
} from "./shared-phone";

afterEach(cleanup);

const of = (key: string, name: string | null, refused = false) => ({
  key,
  name,
  refused,
});

describe("workWords", () => {
  it("counts per person, and refused work apart", () => {
    expect(
      workWords([
        of("a", "Ann"),
        of("b", "Ann"),
        of("c", "Ann", true),
        of("d", null),
      ])
    ).toBe(
      "2 waiting to send for Ann. 1 not accepted for Ann. 1 waiting to send, this phone cannot say for whom."
    );
  });
});

describe("WaitingWorkQuestion", () => {
  function ask(read: () => CountedWork[], before: string | null = "Ann") {
    const onGoOn = vi.fn();
    render(
      <WaitingWorkQuestion
        before={before}
        onGoOn={onGoOn}
        onStay={vi.fn()}
        person="Ben"
        work={read}
      />
    );
    return onGoOn;
  }
  const goOn = () =>
    fireEvent.click(screen.getByRole("button", { name: "Go on as Ben" }));

  it("asks again when more came in, then hands over exactly what it counted", async () => {
    const work = [of("a", "Ann")];
    const onGoOn = ask(() => [...work]);
    work.push(of("b", null));
    goOn();
    expect(onGoOn).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "1 waiting to send for Ann. 1 waiting to send, this phone cannot say for whom. Signing in as Ben deletes it."
    );
    goOn();
    await waitFor(() => expect(onGoOn).toHaveBeenCalledTimes(1));
    expect(onGoOn).toHaveBeenCalledWith(work);
  });

  it("asks again when a job it showed as waiting was refused meanwhile", () => {
    let work = [of("a", "Ann")];
    const onGoOn = ask(() => work);
    work = [of("a", "Ann", true)];
    goOn();
    expect(onGoOn).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "1 not accepted for Ann. Signing in as Ben deletes it."
    );
  });

  it("offers to keep the work when nobody can be named", () => {
    ask(() => [of("a", null)], null);
    expect(
      screen.getByRole("button", { name: "Keep it, do not sign in as Ben" })
    ).toBeInTheDocument();
  });
});

describe("StillSignedIn", () => {
  it("says what signing out deletes, and asks again when there is more", async () => {
    const work = [of("a", "Ann")];
    const onSignOut = vi.fn();
    render(
      <StillSignedIn name="Ann" onSignOut={onSignOut} work={() => [...work]} />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "1 waiting to send for Ann. Signing Ann out deletes it."
    );
    work.push(of("b", "Ann"));
    const button = screen.getByRole("button", { name: "Sign Ann out" });
    fireEvent.click(button);
    expect(onSignOut).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(onSignOut).toHaveBeenCalledWith(work));
    // The host may find that Ann is not here any more: the button works again.
    await waitFor(() => expect(button).toBeEnabled());
  });
});

describe("SignOutQuestion", () => {
  it("names what goes and offers to stay", () => {
    const onStay = vi.fn();
    render(
      <SignOutQuestion
        onSignOut={vi.fn()}
        onStay={onStay}
        waitingWords="not confirmed"
        work={() => [of("a", "Ann")]}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "1 not confirmed for Ann. Signing out deletes it."
    );
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    expect(onStay).toHaveBeenCalledTimes(1);
  });
});
