import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { NotDoneNotice } from "./not-done-notice";

const jar = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => jar }));

beforeEach(() => jar.get.mockReset());

it("says that nothing was sent, what it was and when, in Grenada time", async () => {
  jar.get.mockReturnValue({
    value: `emergency.${Date.parse("2026-12-27T13:05:00Z")}`,
  });
  vi.setSystemTime("2026-12-27T13:06:00Z");
  render(await NotDoneNotice());
  vi.useRealTimers();
  const notice = screen.getByRole("alert");
  expect(notice).toHaveTextContent(
    "The emergency publish was not done at 27 Dec 2026, 09:05 AST. Nothing was sent then."
  );
});

it("shows one notice for each warning, with the way to it", async () => {
  const at = Date.now();
  const ids = ["a", "b"].map(
    (end) => `0a000000-0000-4000-8000-00000000000${end}`
  );
  jar.get.mockReturnValue({
    value: `publish.${at}.${ids[0]}~cancel.${at}.${ids[1]}`,
  });
  render(await NotDoneNotice());
  expect(screen.getAllByRole("alert")).toHaveLength(2);
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href"))
  ).toEqual(ids.map((id) => `/desk/alerts/${id}`));
});

it.each([undefined, { value: "<b>.1" }])("stays away for %j", async (note) => {
  jar.get.mockReturnValue(note);
  expect(await NotDoneNotice()).toBeNull();
});
