import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const ANN = { email: "ann@example.test", full_name: "Ann", id: "account-ann" };
const BEN = { email: "ben@example.test", full_name: "Ben", id: "account-ben" };
const mocks = vi.hoisted(() => ({ refresh: vi.fn(), user: {} as object }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => mocks.user }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

const GO_ON = "Go on as Ben";
const notes = () => screen.queryByLabelText<HTMLInputElement>("Notes");

/** A tab that was just loaded: nothing is remembered from the one before. */
async function openTab() {
  vi.resetModules();
  const { PerAccount } = await import("./per-account");
  return (label = "Notes") => (
    <PerAccount>
      <input aria-label={label} />
    </PerAccount>
  );
}

beforeEach(() => {
  mocks.user = ANN;
  mocks.refresh.mockClear();
});

it("keeps the page and what was typed while the same person reads it again", async () => {
  const page = await openTab();
  const { rerender } = render(page());
  fireEvent.change(notes() as HTMLInputElement, { target: { value: "Haze" } });
  rerender(page());
  expect(notes()?.value).toBe("Haze");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("stops when a refresh brings another person's page", async () => {
  const page = await openTab();
  const { rerender } = render(page());
  mocks.user = BEN;
  rerender(page());
  expect(notes()).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain(
    "Ben is signed in now"
  );
  expect(screen.getByRole("button", { name: GO_ON })).toBeTruthy();

  // The first person signed in again in another tab and comes back to this one.
  fireEvent.focus(window);
  expect(mocks.refresh).toHaveBeenCalledOnce();
  mocks.user = ANN;
  rerender(page());
  expect(notes()).toBeTruthy();
});

it("still stops when the layout was left and opened again", async () => {
  const page = await openTab();
  render(page()).unmount();
  mocks.user = BEN;
  render(page());
  expect(notes()).toBeNull();
  expect(screen.getByRole("button", { name: GO_ON })).toBeTruthy();
});

it("asks nothing of the person who loads the page", async () => {
  mocks.user = ANN;
  render((await openTab())()).unmount();
  mocks.user = BEN;
  render((await openTab())());
  expect(notes()).toBeTruthy();
});
