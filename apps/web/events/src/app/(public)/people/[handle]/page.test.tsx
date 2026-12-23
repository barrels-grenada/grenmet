import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const { getPersonByHandle } = vi.hoisted(() => ({
  getPersonByHandle: vi.fn(),
}));

vi.mock("@/data/events-api", () => ({ getPersonByHandle }));
vi.mock("@/components/community/connect-actions", () => ({
  ConnectActions: () => null,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
}));

import ProfilePage, { generateMetadata } from "./page";

const params = Promise.resolve({ handle: "dana" });

it("asks to try again shortly after too many member pages", async () => {
  getPersonByHandle.mockResolvedValue("busy");
  render(await ProfilePage({ params }));
  expect(
    screen.getByRole("heading", { name: "Try again shortly" })
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Browse events" })).toHaveAttribute(
    "href",
    "/"
  );
  expect(await generateMetadata({ params })).toEqual({
    title: "Try again shortly",
    robots: { index: false },
  });
});

it("still answers not found for an unknown member", async () => {
  getPersonByHandle.mockResolvedValue(null);
  await expect(ProfilePage({ params })).rejects.toThrow("not found");
  expect(await generateMetadata({ params })).toEqual({});
});
