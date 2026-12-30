import { AuthApiError } from "@barrelsgd/auth";
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookie: vi.fn(),
  exchange: vi.fn(),
  staffMe: vi.fn(),
}));
vi.mock("@/lib/server-session", () => ({
  exchangeSessionForAccessToken: mocks.exchange,
  readSessionCookie: mocks.cookie,
  serviceClient: async () => "client",
}));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<object>()),
  authGetStaffMe: () => ({ unwrap: mocks.staffMe }),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-return-to": "/bus/stops?q=1" }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/components/shell", () => ({
  Shell: ({
    children,
    service,
    title,
  }: {
    children: React.ReactNode;
    service: string;
    title: string;
  }) => (
    <div data-testid={service} title={title}>
      {children}
    </div>
  ),
}));
vi.mock("./service-client", () => ({
  ServiceClient: ({ children }: { children: React.ReactNode }) => children,
}));

import { ServiceFrame } from "./service-frame";

const show = async () =>
  render(await ServiceFrame({ children: <p>Stops</p>, service: "bus" }));
const SIGN_IN = "redirect /signin?returnTo=%2Fbus%2Fstops%3Fq%3D1";

beforeEach(() => {
  mocks.cookie.mockResolvedValue("secret");
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { email: "a@b.test", full_name: "Ada", id: "a", is_active: true },
  });
  mocks.staffMe.mockResolvedValue({ id: "a" });
});

it("lets staff in without asking for an organisation", async () => {
  await show();
  expect(screen.getByTestId("bus")).toHaveAttribute("title", "Bus");
  expect(screen.getByText("Stops")).toBeInTheDocument();
});

it.each([
  ["no session", () => mocks.cookie.mockResolvedValue(null)],
  [
    "a session that is over",
    () => mocks.exchange.mockRejectedValue(new AuthApiError(401, "Over")),
  ],
])("sends %s to sign in, and back to the page", async (_, arrange) => {
  arrange();
  await expect(show()).rejects.toThrow(SIGN_IN);
});

it("keeps out who is no staff, and says why", async () => {
  mocks.staffMe.mockRejectedValue(new AuthApiError(403, "Staff only"));
  await show();
  expect(
    screen.getByRole("heading", { name: "For airport staff" })
  ).toBeInTheDocument();
  expect(screen.getByText("Staff only")).toBeInTheDocument();
  expect(screen.queryByText("Stops")).toBeNull();
});

it("asks for two-step sign-in where the API does", async () => {
  mocks.staffMe.mockRejectedValue(
    new AuthApiError(403, "Set up two-step verification to go on")
  );
  await show();
  expect(
    screen.getByRole("link", { name: "Open account security" })
  ).toHaveAttribute("href", "http://localhost:3000/security");
  expect(screen.queryByText("Stops")).toBeNull();
});

it("shows the error page when nobody can say who is staff", async () => {
  mocks.staffMe.mockRejectedValue(new AuthApiError(503, "Down"));
  await expect(show()).rejects.toThrow("Down");
});
