import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ mine: vi.fn(), rights: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/lib/api", () => ({ listMyMemberships: mocks.mine }));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({ accessToken: "t", email: "a@b.test", userId: "a" }),
}));
vi.mock("@/lib/service-rights", async (original) => ({
  ...(await original<object>()),
  readServiceRights: mocks.rights,
}));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: React.ReactNode }) => children,
}));

import { NO_SERVICES } from "@/lib/service-rights";
import Home from "./page";

const BUS = /^Bus/u;
const NO_ORGANISATION = /No organisation yet/u;
const member = (slug: string) => ({
  membership_id: slug,
  organisation: { name: slug, slug },
  status: "active",
});

beforeEach(() => {
  mocks.mine.mockResolvedValue([]);
  mocks.rights.mockResolvedValue(NO_SERVICES);
});

it("offers the services to somebody without an organisation", async () => {
  mocks.rights.mockResolvedValue({ ...NO_SERVICES, bus: true });
  render(await Home());
  expect(screen.getByRole("link", { name: BUS })).toHaveAttribute(
    "href",
    "/bus"
  );
  expect(screen.queryByText(NO_ORGANISATION)).toBeNull();
});

it("says whom to ask when there is neither", async () => {
  render(await Home());
  expect(screen.getByText(NO_ORGANISATION)).toBeInTheDocument();
});

it("lists several organisations beside the services", async () => {
  mocks.mine.mockResolvedValue([member("gaa"), member("met")]);
  mocks.rights.mockResolvedValue({ ...NO_SERVICES, stores: true });
  render(await Home());
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href"))
  ).toEqual(["/stores", "/gaa", "/met"]);
});

it("still opens the one organisation at once", async () => {
  mocks.mine.mockResolvedValue([member("gaa")]);
  await expect(Home()).rejects.toThrow("redirect /gaa");
});

it("leads with the button to report something, once tickets are on", async () => {
  mocks.rights.mockResolvedValue({ ...NO_SERVICES, tickets: true });
  render(await Home());
  expect(screen.getAllByRole("link")[0]).toHaveAttribute(
    "href",
    "/tickets/new"
  );
  expect(screen.queryByText(NO_ORGANISATION)).toBeNull();
});
