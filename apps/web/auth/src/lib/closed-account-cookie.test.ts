import { beforeEach, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(store) }));
vi.mock("./env", () => ({ env: { NODE_ENV: "production" } }));

import { forgetProof, readProof, rememberProof } from "./closed-account-cookie";

const VALUE = /^[0-9a-f]{64}\.proof$/u;
const NAME = "__Host-closed_account_proof";

beforeEach(() => vi.clearAllMocks());

it("keeps the proof where no script or other site can read it, for ten minutes", async () => {
  await rememberProof("ann@example.com", "proof");
  expect(store.set).toHaveBeenCalledWith(NAME, expect.stringMatching(VALUE), {
    httpOnly: true,
    maxAge: 600,
    path: "/",
    sameSite: "strict",
    secure: true,
  });
});

it("reads it back, and forgets it", async () => {
  await rememberProof("ann@example.com", "proof");
  store.get.mockReturnValue({ value: store.set.mock.calls[0]?.[1] });
  expect(await readProof("ann@example.com")).toBe("proof");
  // Another tab, another account: this page gets nothing.
  expect(await readProof("ben@example.com")).toBeNull();
  expect(store.get).toHaveBeenCalledWith(NAME);
  await forgetProof();
  expect(store.delete).toHaveBeenCalledWith({
    name: NAME,
    path: "/",
    secure: true,
  });
});
