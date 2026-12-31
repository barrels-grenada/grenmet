import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookie: vi.fn(),
  fetch: vi.fn(),
  report: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("@/lib/server-session", () => ({
  authApiFetch: mocks.fetch,
  exchangeSessionForAccessToken: () =>
    Promise.resolve({ access_token: "token" }),
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
  readSessionCookie: mocks.cookie,
}));

import ClimatePage from "./page";

const NAME = "Open Climate Bulletin";

beforeEach(() => {
  mocks.cookie.mockResolvedValue("secret");
  mocks.report.mockClear();
});

it("links to the bulletin desk for a person who may open it", async () => {
  mocks.fetch.mockResolvedValue({ products: [] });
  render(await ClimatePage());
  expect(screen.getByRole("link", { name: NAME })).toHaveAttribute(
    "href",
    "/wxproducts/climate"
  );
});

it("hides the link when the API refuses the person", async () => {
  mocks.fetch.mockRejectedValue({ status: 403 });
  render(await ClimatePage());
  expect(screen.queryByRole("link", { name: NAME })).not.toBeInTheDocument();
  expect(mocks.report).not.toHaveBeenCalled();
});

it("keeps the link and reports when the check itself fails", async () => {
  mocks.fetch.mockRejectedValue({ status: 503 });
  render(await ClimatePage());
  expect(screen.getByRole("link", { name: NAME })).toBeInTheDocument();
  expect(mocks.report).toHaveBeenCalled();
});
