import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The real server client runs here; only the request context and the network are stood in.
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "http://api.test",
    authApiPrefix: "/api/v1",
  }),
}));

import { restoreClosedAccount } from "@/lib/roles-api";

const USER_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const CLOSURE_ID = "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";
const PERSON = {
  created_at: "2026-12-01T10:00:00Z",
  email: "ada@example.org",
  first_name: "Ada",
  full_name: "Ada Lovelace",
  id: USER_ID,
  last_name: "Lovelace",
  updated_at: "2026-12-31T10:00:00Z",
  username: "ada",
};

const network = vi.fn<typeof fetch>();

describe("restoreClosedAccount", () => {
  beforeEach(() => {
    network.mockReset();
    vi.stubGlobal("fetch", network);
  });

  it("switches the account on with what the administrator chose", async () => {
    network.mockResolvedValue(Response.json(PERSON));
    const person = await restoreClosedAccount("staff-token", USER_ID, {
      email: "ada.new@example.org",
      remove_authenticator: true,
      restore_closure_id: CLOSURE_ID,
    });

    expect(person).toMatchObject({ id: USER_ID, is_active: true });
    expect(network).toHaveBeenCalledOnce();
    const [url, init] = network.mock.calls[0] ?? [];
    expect(String(url)).toBe(`http://api.test/api/v1/auth/users/${USER_ID}`);
    expect(init?.method).toBe("PATCH");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer staff-token"
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      email: "ada.new@example.org",
      is_active: true,
      remove_authenticator: true,
      restore_closure_id: CLOSURE_ID,
    });
  });

  it("passes a refusal on with its status and sentence", async () => {
    network.mockResolvedValue(
      Response.json({ detail: "That closing has ended." }, { status: 409 })
    );
    const refused = restoreClosedAccount("staff-token", USER_ID, {
      restore_closure_id: CLOSURE_ID,
    });

    await expect(refused).rejects.toBeInstanceOf(AuthApiError);
    await expect(refused).rejects.toMatchObject({
      detail: "That closing has ended.",
      status: 409,
    });
  });
});
