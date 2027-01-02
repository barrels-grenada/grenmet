import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authApiFetch: vi.fn(),
  authApiFetchResponse: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@barrelsgd/auth/server", () => ({
  authApiFetch: mocks.authApiFetch,
  authApiFetchResponse: mocks.authApiFetchResponse,
  requestApiClient: async () =>
    createFetch({
      baseURL: "https://api.test",
      transport: async (request) => {
        const body = await mocks.send(
          request.method,
          request.url,
          request.body
        );
        return Response.json(body);
      },
    }),
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));

import { createFetch } from "@barrelsgd/api-client";
import {
  appointFirstHrAdmin,
  createRole,
  deleteRole,
  getUser,
  grantRoleLink,
  listHrEmployers,
  listPeople,
  listRoleAssignments,
  listRoles,
  readAdminPerson,
  readRole,
  revokeRoleAssignment,
  revokeRoleLink,
  updateRole,
} from "@/lib/roles-api";

const ROLE_ID = "3f2b8c1e-9a4d-4e7f-8b2a-1c2d3e4f5a6b";
const USER_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const ASSIGNMENT_ID = "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";
const TOKEN = { accessToken: "staff-token" };

describe("roles API client", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authApiFetch.mockResolvedValue({});
    mocks.authApiFetchResponse.mockResolvedValue(
      new Response(null, { status: 204 })
    );
  });

  it("lists roles on the admin route, one page of the largest size", async () => {
    await listRoles("staff-token");
    expect(mocks.authApiFetch).toHaveBeenCalledWith(
      {},
      "/auth/admin/roles?page=1&size=100",
      expect.anything(),
      TOKEN
    );
  });

  it("reads one role by id", async () => {
    await readRole("staff-token", ROLE_ID);
    expect(mocks.authApiFetch).toHaveBeenCalledWith(
      {},
      `/auth/admin/roles/${ROLE_ID}`,
      expect.anything(),
      TOKEN
    );
  });

  it("creates a role with a POST body", async () => {
    const body = { name: "console-staff", description: "Staff" };
    await createRole("staff-token", body);
    expect(mocks.authApiFetch).toHaveBeenCalledWith(
      {},
      "/auth/admin/roles",
      expect.anything(),
      { ...TOKEN, body, method: "POST" }
    );
  });

  it("updates a role with a PATCH body", async () => {
    const body = { name: "renamed" };
    await updateRole("staff-token", ROLE_ID, body);
    expect(mocks.authApiFetch).toHaveBeenCalledWith(
      {},
      `/auth/admin/roles/${ROLE_ID}`,
      expect.anything(),
      { ...TOKEN, body, method: "PATCH" }
    );
  });

  it("deletes a role with a DELETE and returns nothing", async () => {
    await expect(deleteRole("staff-token", ROLE_ID)).resolves.toBeUndefined();
    expect(mocks.authApiFetchResponse).toHaveBeenCalledWith(
      {},
      `/auth/admin/roles/${ROLE_ID}`,
      { ...TOKEN, method: "DELETE" }
    );
  });

  it("lists people with only the filters that are set", async () => {
    await listPeople("staff-token", { page: 2, size: 25 });
    expect(mocks.authApiFetch).toHaveBeenLastCalledWith(
      {},
      "/auth/admin/people?page=2&size=25",
      expect.anything(),
      TOKEN
    );
  });

  it("lists people with a search and a status", async () => {
    await listPeople("staff-token", {
      page: 1,
      search: "ada",
      size: 25,
      status: "pending",
    });
    expect(mocks.authApiFetch).toHaveBeenLastCalledWith(
      {},
      "/auth/admin/people?page=1&size=25&search=ada&status=pending",
      expect.anything(),
      TOKEN
    );
  });

  it("reads the account for the person page through the legacy user route", async () => {
    await getUser("staff-token", USER_ID);
    expect(mocks.authApiFetch).toHaveBeenCalledWith(
      {},
      `/auth/users/${USER_ID}`,
      expect.anything(),
      TOKEN
    );
  });

  it("grants a plain role link with a PUT", async () => {
    await grantRoleLink("staff-token", USER_ID, ROLE_ID);
    expect(mocks.authApiFetch).toHaveBeenCalledWith(
      {},
      `/auth/admin/people/${USER_ID}/roles/${ROLE_ID}`,
      expect.anything(),
      { ...TOKEN, method: "PUT" }
    );
  });

  it("revokes a plain role link with a DELETE", async () => {
    await revokeRoleLink("staff-token", USER_ID, ROLE_ID);
    expect(mocks.authApiFetch).toHaveBeenCalledWith(
      {},
      `/auth/admin/people/${USER_ID}/roles/${ROLE_ID}`,
      expect.anything(),
      { ...TOKEN, method: "DELETE" }
    );
  });

  it("lists a person's organisation assignments by user id", async () => {
    await listRoleAssignments("staff-token", USER_ID);
    expect(mocks.authApiFetch).toHaveBeenCalledWith(
      {},
      `/auth/admin/role-assignments?user_id=${USER_ID}`,
      expect.anything(),
      TOKEN
    );
  });

  it("revokes an assignment with a DELETE and returns nothing", async () => {
    await expect(
      revokeRoleAssignment("staff-token", ASSIGNMENT_ID)
    ).resolves.toBeUndefined();
    expect(mocks.authApiFetchResponse).toHaveBeenCalledWith(
      {},
      `/auth/admin/role-assignments/${ASSIGNMENT_ID}`,
      { ...TOKEN, method: "DELETE" }
    );
  });

  it("reads every page of the organisations", async () => {
    const one = { id: "one", name: "One", has_hr_admin: false };
    const two = { id: "two", name: "Two", has_hr_admin: true };
    mocks.send
      .mockResolvedValueOnce({ data: [one], count: 2, page: 1, size: 100 })
      .mockResolvedValueOnce({ data: [two], count: 2, page: 2, size: 100 });
    await expect(listHrEmployers("staff-token")).resolves.toEqual([one, two]);
    expect(mocks.send.mock.calls.map(([, url]) => url)).toEqual([
      "https://api.test/api/v1/auth/admin/organisations?page=1&size=100",
      "https://api.test/api/v1/auth/admin/organisations?page=2&size=100",
    ]);
  });

  it("appoints with only the person in the body", async () => {
    mocks.send.mockResolvedValue({
      id: ASSIGNMENT_ID,
      user_id: USER_ID,
      role_id: ROLE_ID,
      organisation_id: "a b",
      scope: "ALL",
      effective_from: "2027-01-02T00:00:00Z",
      created_at: "2027-01-02T00:00:00Z",
      updated_at: "2027-01-02T00:00:00Z",
    });
    await appointFirstHrAdmin("staff-token", "a b", USER_ID);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      "POST",
      "https://api.test/api/v1/auth/admin/organisations/a%20b/first-hr-admin",
      JSON.stringify({ user_id: USER_ID })
    );
  });

  it("reads the person the page names", async () => {
    mocks.send.mockResolvedValue({
      id: USER_ID,
      full_name: "Ada",
      email: "ada@example.org",
      status: "active",
      is_superuser: false,
      created_at: "2027-01-02T00:00:00Z",
    });
    await expect(
      readAdminPerson("staff-token", USER_ID)
    ).resolves.toMatchObject({ id: USER_ID });
    expect(mocks.send.mock.calls[0]?.[1]).toBe(
      `https://api.test/api/v1/auth/admin/people/${USER_ID}`
    );
  });
});
