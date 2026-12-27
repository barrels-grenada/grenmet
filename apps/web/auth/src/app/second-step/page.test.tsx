// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("next/cache", () => ({ unstable_noStore: () => undefined }));
const signedInPerson = vi.hoisted(() => vi.fn());
vi.mock("@/lib/signed-in-person", () => ({
  signedInPerson,
  whoIsSigningInPath: (returnTo: string) => `/?ask=1&returnTo=${returnTo}`,
}));
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  AuthHeading: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("./second-step-form", () => ({
  SecondStepForm: (props: { account: string; returnTo: string }) => (
    <p data-testid="form">{JSON.stringify(props)}</p>
  ),
}));

import SecondStepPage from "./page";

const visit = (params: Record<string, string> = {}) =>
  SecondStepPage({
    searchParams: Promise.resolve({ returnTo: "/x", ...params }),
  });

beforeEach(() => vi.resetAllMocks());

it("draws the form for the signed-in account", async () => {
  signedInPerson.mockResolvedValue({ id: "ann" });
  render(await visit());
  expect(JSON.parse(screen.getByTestId("form").textContent ?? "")).toEqual({
    account: "ann",
    returnTo: "/x",
  });
});

it("returns to the app with the account's id", async () => {
  signedInPerson.mockResolvedValue({ id: "ann" });
  render(await visit({ account: "ann", returnTo: "/continue?app=a" }));
  expect(
    JSON.parse(screen.getByTestId("form").textContent ?? "").returnTo
  ).toBe("/continue?app=a&account=ann");
});

it("asks who is signing in when it was opened for another account", async () => {
  signedInPerson.mockResolvedValue({ id: "ben" });
  await expect(visit({ account: "ann" })).rejects.toThrow(
    "redirect:/?ask=1&returnTo=/x"
  );
});

it("asks who is signing in when the app it leads to was for another account", async () => {
  signedInPerson.mockResolvedValue({ id: "ben" });
  await expect(
    visit({ returnTo: "/continue?app=a&account=ann" })
  ).rejects.toThrow("redirect:/?ask=1");
});

it("names no account when the auth service can't say", async () => {
  signedInPerson.mockRejectedValue(new Error("down"));
  render(await visit());
  expect(JSON.parse(screen.getByTestId("form").textContent ?? "").account).toBe(
    ""
  );
});

it("asks a signed-out visitor to sign in, then comes back", async () => {
  signedInPerson.mockResolvedValue(null);
  await expect(visit()).rejects.toThrow(
    `redirect:/?returnTo=${encodeURIComponent("/second-step?returnTo=%2Fx")}`
  );
});
