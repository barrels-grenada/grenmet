import {
  authGetOnboardingStatusQueryKey,
  authGetRoleAssignmentsQueryKey,
  authGetUsersQueryKey,
  hrGetHrEmploymentQueryKey,
  hrGetPeriodQueryKey,
  hrListDepartmentMembersQueryKey,
  hrListPeriodsQueryKey,
} from "@barrelsgd/api-client";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
  invalidateAfterAccountChange,
  invalidateAfterEmploymentChange,
  invalidateAfterRosterImport,
  invalidateAfterUserOnboard,
} from "./hr-invalidation";

function fakeClient() {
  const invalidateQueries = vi.fn().mockResolvedValue(undefined);
  const cancelQueries = vi.fn().mockResolvedValue(undefined);
  return {
    client: { cancelQueries, invalidateQueries } as unknown as QueryClient,
    invalidateQueries,
  };
}

function invalidatedKeys(spy: ReturnType<typeof vi.fn>): string[] {
  return spy.mock.calls.map((call) => JSON.stringify(call[0].queryKey));
}

describe("a first reading that is under way during a change", () => {
  it("is started anew, so that its answer is not from before", async () => {
    const client = new QueryClient();
    const queryKey = authGetRoleAssignmentsQueryKey({
      query: { user_id: "u-1" },
    });
    const answers: ((text: string) => void)[] = [];
    const stop = new QueryObserver<string>(client, {
      queryFn: () =>
        new Promise<string>((resolve) => {
          answers.push(resolve);
        }),
      queryKey,
    }).subscribe(() => undefined);
    expect(answers).toHaveLength(1);

    const read = invalidateAfterAccountChange(client, "u-1");
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[0]?.("before the change");
    answers[1]?.("after the change");
    await read;
    expect(client.getQueryData(queryKey)).toBe("after the change");
    stop();
    client.clear();
  });
});

describe("invalidateAfterRosterImport", () => {
  it("targets periods, members, and the specific period — never a blanket invalidate", async () => {
    const { client, invalidateQueries } = fakeClient();
    await invalidateAfterRosterImport(client, {
      departmentId: "dept_met",
      periodId: "p-1",
    });
    const keys = invalidatedKeys(invalidateQueries);
    expect(keys).toContain(
      JSON.stringify(
        hrListPeriodsQueryKey({
          query: {
            department_id: "dept_met",
          },
        })
      )
    );
    expect(keys).toContain(
      JSON.stringify(
        hrListDepartmentMembersQueryKey({ path: { department_id: "dept_met" } })
      )
    );
    expect(keys).toContain(
      JSON.stringify(
        hrGetPeriodQueryKey({
          path: { period_id: "p-1" },
        })
      )
    );
    // Every call carries a specific queryKey — no app-wide invalidate.
    for (const call of invalidateQueries.mock.calls) {
      expect(call[0]?.queryKey).toBeDefined();
    }
  });

  it("omits the period-detail key when no periodId is given", async () => {
    const { client, invalidateQueries } = fakeClient();
    await invalidateAfterRosterImport(client, { departmentId: "dept_met" });
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
  });
});

describe("invalidateAfterAccountChange", () => {
  it("reads the table, the sign-in state of the person and the roles again", async () => {
    const { client, invalidateQueries } = fakeClient();
    await invalidateAfterAccountChange(client, "u-1");
    expect(invalidatedKeys(invalidateQueries)).toEqual(
      [
        authGetUsersQueryKey({}),
        authGetOnboardingStatusQueryKey({ path: { user_id: "u-1" } }),
        authGetRoleAssignmentsQueryKey({}),
      ].map((key) => JSON.stringify(key))
    );
  });
});

describe("invalidateAfterEmploymentChange", () => {
  it("invalidates employment, users, and both old+new department members (deduped)", async () => {
    const { client, invalidateQueries } = fakeClient();
    await invalidateAfterEmploymentChange(client, {
      userId: "u-1",
      departmentIds: ["dept_old", "dept_new", undefined, "dept_new"],
    });
    const keys = invalidatedKeys(invalidateQueries);
    expect(keys).toContain(
      JSON.stringify(
        hrGetHrEmploymentQueryKey({
          path: { user_id: "u-1" },
        })
      )
    );
    expect(keys).toContain(JSON.stringify(authGetUsersQueryKey({})));
    expect(keys).toContain(
      JSON.stringify(
        hrListDepartmentMembersQueryKey({ path: { department_id: "dept_old" } })
      )
    );
    expect(keys).toContain(
      JSON.stringify(
        hrListDepartmentMembersQueryKey({ path: { department_id: "dept_new" } })
      )
    );
    // employment + users + 2 unique departments = 4 (duplicate/undefined dropped).
    expect(invalidateQueries).toHaveBeenCalledTimes(4);
  });
});

describe("invalidateAfterUserOnboard", () => {
  it("invalidates users, role assignments, and the department members", async () => {
    const { client, invalidateQueries } = fakeClient();
    await invalidateAfterUserOnboard(client, { departmentId: "dept_met" });
    const keys = invalidatedKeys(invalidateQueries);
    expect(keys).toContain(JSON.stringify(authGetUsersQueryKey({})));
    expect(keys).toContain(JSON.stringify(authGetRoleAssignmentsQueryKey({})));
    expect(keys).toContain(
      JSON.stringify(
        hrListDepartmentMembersQueryKey({ path: { department_id: "dept_met" } })
      )
    );
    expect(invalidateQueries).toHaveBeenCalledTimes(3);
  });

  it("skips department members when no department is given", async () => {
    const { client, invalidateQueries } = fakeClient();
    await invalidateAfterUserOnboard(client, {});
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
  });
});
