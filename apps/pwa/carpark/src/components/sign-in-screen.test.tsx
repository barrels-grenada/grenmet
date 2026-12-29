// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SignInScreen } from "@/components/sign-in-screen";

afterEach(cleanup);

it("can start again when the browser brings the page back", () => {
  render(
    <SignInScreen notice={null} onStart={() => new Promise(() => undefined)} />
  );
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();

  const back = new Event("pageshow");
  Object.defineProperty(back, "persisted", { value: true });
  fireEvent(window, back);

  expect(
    screen.getByRole("button", { name: "Sign in with Barrels" })
  ).toBeEnabled();
});
