import { ResponseError } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const getPerson = vi.fn();
const reportError = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getSession: async () => null }));
vi.mock("@/lib/api", () => ({ apiOptions: () => ({}) }));
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));
vi.mock("@/components/community/connect-actions", () => ({
  ConnectActions: () => null,
}));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  eventsGetPerson: () => getPerson(),
}));

const { default: ProfilePage, generateMetadata } = await import("./page");
const params = Promise.resolve({ handle: "trail" });

function refuse(status: number) {
  const error = new ResponseError({
    data: {},
    status,
    statusText: "",
    request: new Request("about:blank"),
    response: new Response(null, { status }),
  });
  getPerson.mockReturnValue({ unwrap: () => Promise.reject(error) });
  return error;
}

it("asks visitors to wait on a 429 without reporting a fault", async () => {
  refuse(429);
  expect(await generateMetadata({ params })).toEqual({
    robots: { index: false },
  });
  render(await ProfilePage({ params }));
  expect(screen.getByText("Please wait a minute and try again.")).toBeTruthy();
  expect(reportError).not.toHaveBeenCalled();
});

it("keeps missing profiles and unexpected faults distinct", async () => {
  refuse(404);
  expect(await generateMetadata({ params })).toEqual({});
  const fault = refuse(500);
  await expect(ProfilePage({ params })).rejects.toBe(fault);
});
