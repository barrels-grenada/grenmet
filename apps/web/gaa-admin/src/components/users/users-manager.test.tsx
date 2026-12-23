import type { UserPublic } from "@barrelsgd/api-client";
import {
  authGetRoleAssignmentsQueryKey,
  authGetRolesQueryKey,
  authGetUsersQueryKey,
  configureApiClient,
} from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactElement } from "react";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { rememberUser, useStaffRefusal } from "./use-all-pages";
import { UsersManager } from "./users-manager";
import {
  roleFilterOptions,
  statusFilterOptions,
  toUserRows,
} from "./users-row";

const actor = vi.hoisted(() => ({ is_superuser: true }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => actor }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const BASE = "http://localhost";
const ASSIGNMENTS = `${BASE}/api/v1/auth/role-assignments`;
const NEW_USER_LABEL = /New user/u;
const OPEN_ACTIONS = /^Open actions for /u;
const ALL_101 = /^101 people/u;
const FIRST_100 = /^100 of 101 people loaded/u;

const ROLES = {
  data: [
    {
      id: "r-staff",
      name: "staff",
      description: "",
      created_at: "2026-01-01T00:00:00+0000",
      updated_at: "2026-01-01T00:00:00+0000",
    },
    {
      id: "r-sup",
      name: "hr-supervisor",
      description: "",
      created_at: "2026-01-01T00:00:00+0000",
      updated_at: "2026-01-01T00:00:00+0000",
    },
    {
      id: "r-admin",
      name: "hr-admin",
      description: "",
      created_at: "2026-01-01T00:00:00+0000",
      updated_at: "2026-01-01T00:00:00+0000",
    },
  ],
  count: 3,
  page: 1,
  size: 100,
};

const USERS = {
  data: [
    {
      id: "u-1",
      email: "gexample07@example.com",
      username: "gexample07",
      first_name: "Grove",
      last_name: "Example07",
      is_active: true,
      is_superuser: false,
    },
    {
      id: "u-2",
      email: "admin@example.com",
      username: "admin",
      first_name: "Example",
      last_name: "Admin",
      is_active: true,
      is_superuser: true,
    },
    {
      id: "u-3",
      email: "iframe@example.com",
      username: "iframe",
      first_name: "Ilene",
      last_name: "Frame",
      is_active: false,
      is_superuser: false,
    },
  ],
  count: 3,
  page: 1,
  size: 100,
};

// u-1 → staff, u-2 → hr-admin. u-3 has no assignment (renders "—").
const ROLE_ASSIGNMENTS = {
  data: [
    {
      id: "a-1",
      user_id: "u-1",
      role_id: "r-staff",
      scope: "SELF",
      effective_from: "2026-01-01T00:00:00+0000",
      created_at: "2026-01-01T00:00:00+0000",
      updated_at: "2026-01-01T00:00:00+0000",
    },
    {
      id: "a-2",
      user_id: "u-2",
      role_id: "r-admin",
      scope: "ALL",
      effective_from: "2026-01-01T00:00:00+0000",
      created_at: "2026-01-01T00:00:00+0000",
      updated_at: "2026-01-01T00:00:00+0000",
    },
  ],
  count: 2,
  page: 1,
  size: 100,
};

const DEPARTMENTS = {
  data: [{ id: "dept_met", name: "Meteorological Department" }],
  count: 1,
};

const server = setupServer(
  http.get(`${BASE}/api/v1/hr/organisation`, () =>
    HttpResponse.json({
      units: [],
      positions: [
        {
          id: "GMS_SENIOR_TECH",
          unit_id: "dept_met",
          title: "Forecaster (Senior Supervisor)",
        },
      ],
    })
  ),
  http.get(`${BASE}/api/v1/auth/users`, () => HttpResponse.json(USERS)),
  http.get(`${BASE}/api/v1/auth/roles`, () => HttpResponse.json(ROLES)),
  http.get(`${BASE}/api/v1/auth/role-assignments`, () =>
    HttpResponse.json(ROLE_ASSIGNMENTS)
  ),
  http.get(`${BASE}/api/v1/hr/departments`, () =>
    HttpResponse.json(DEPARTMENTS)
  )
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  actor.is_superuser = true;
});
afterAll(() => server.close());

function renderUsers() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <UsersManager />
    </QueryClientProvider>
  );
}

describe("UsersManager", () => {
  it("shows a desktop table and a phone card list, without bulk checkboxes in the cards", async () => {
    renderUsers();
    await screen.findAllByText("Grove Example07");
    const cards = screen.getByRole("list", { name: "Results" });
    expect(cards.className).toContain("md:hidden");
    const tableWrapper = screen.getByRole("table").closest(".hidden");
    expect(tableWrapper?.className).toContain("md:block");
    expect(within(cards).queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0);
  });

  it("hides global account creation for scoped managers", async () => {
    actor.is_superuser = false;
    renderUsers();
    await screen.findAllByText("Grove Example07");
    expect(
      screen.queryByRole("button", { name: NEW_USER_LABEL })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Create account" })
    ).not.toBeInTheDocument();
  });
  it("lists users with roles, status pills, and superuser badge; filters by search", async () => {
    renderUsers();

    expect(
      (await screen.findAllByText("Grove Example07")).at(0)
    ).toBeInTheDocument();
    expect(screen.getAllByText("Example Admin").at(0)).toBeInTheDocument();
    expect(screen.getAllByText("superuser").at(0)).toBeInTheDocument();

    // Roles are joined client-side from the role-assignments query.
    expect((await screen.findAllByText("staff")).at(0)).toBeInTheDocument();
    expect(screen.getAllByText("hr-admin").at(0)).toBeInTheDocument();

    // Status pills reflect is_active (u-3 is deactivated).
    expect(screen.getAllByText("Active").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Deactivated").at(0)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search users"), {
      target: { value: "example07" },
    });
    expect(screen.getAllByText("Grove Example07").at(0)).toBeInTheDocument();
    expect(screen.queryByText("Example Admin")).not.toBeInTheDocument();
  });

  it("onboards a user: account, roles (baseline + suggested), employment", async () => {
    const posted: {
      users: unknown[];
      assignments: unknown[];
      employment: unknown[];
    } = { users: [], assignments: [], employment: [] };
    server.use(
      http.post(`${BASE}/api/v1/auth/users`, async ({ request }) => {
        posted.users.push(await request.json());
        return HttpResponse.json(
          { ...USERS.data[0], id: "u-new", username: "texample20" },
          { status: 201 }
        );
      }),
      http.post(`${BASE}/api/v1/auth/role-assignments`, async ({ request }) => {
        expect(posted.employment).toHaveLength(1);
        const body = (await request.json()) as Record<string, string>;
        posted.assignments.push(body);
        return HttpResponse.json(
          {
            id: `a-${posted.assignments.length}`,
            user_id: body.user_id,
            role_id: body.role_id,
            scope: "SELF",
            effective_from: "2026-07-04T00:00:00+0000",
            created_at: "2026-07-04T00:00:00+0000",
            updated_at: "2026-07-04T00:00:00+0000",
          },
          { status: 201 }
        );
      }),
      http.post(`${BASE}/api/v1/hr/employment/u-new`, async ({ request }) => {
        posted.employment.push(await request.json());
        return HttpResponse.json(
          {
            id: "e-1",
            user_id: "u-new",
            employee_number: "GMD-100",
            department_id: "dept_met",
            position: "Forecaster (Senior Supervisor)",
            employment_type: "FULL_TIME",
            status: "ACTIVE",
          },
          { status: 201 }
        );
      })
    );

    renderUsers();
    await screen.findAllByText("Grove Example07");

    fireEvent.click(screen.getByRole("button", { name: NEW_USER_LABEL }));
    fireEvent.change(await screen.findByLabelText("First name"), {
      target: { value: "Tessa" },
    });
    fireEvent.change(screen.getByLabelText("Last name"), {
      target: { value: "Example20" },
    });
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "texample20" },
    });
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "texample20@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Temporary password"), {
      target: { value: "changeme123" },
    });
    fireEvent.change(screen.getByLabelText("Employee number"), {
      target: { value: "GMD-100" },
    });
    await screen.findByRole("option", {
      name: "Forecaster (Senior Supervisor)",
    });
    fireEvent.change(screen.getByLabelText("Position"), {
      target: { value: "Forecaster (Senior Supervisor)" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Create user" }));

    await waitFor(() => {
      expect(posted.assignments).toHaveLength(1);
    });
    expect(posted.users).toHaveLength(1);
    // Job titles never grant approval authority; onboarding defaults to self-service.
    expect(posted.assignments).toEqual([
      {
        user_id: "u-new",
        role_id: "r-staff",
        scope: "SELF",
        department_id: null,
      },
    ]);
    expect(posted.employment[0]).toEqual({
      employee_number: "GMD-100",
      department_id: "dept_met",
      position: "Forecaster (Senior Supervisor)",
    });
  });
});

describe("toUserRows", () => {
  const roles = [
    { id: "r-staff", name: "staff", description: "" },
    { id: "r-admin", name: "hr-admin", description: "" },
  ] as Parameters<typeof toUserRows>[1];

  const users = [
    {
      id: "u-1",
      email: "gexample07@example.com",
      username: "gexample07",
      first_name: "Grove",
      last_name: "Example07",
      full_name: "",
      is_active: true,
      is_superuser: false,
      created_at: "2024-06-24T09:23:00+0000",
      updated_at: "2024-06-24T09:23:00+0000",
    },
    {
      id: "u-2",
      email: "admin@example.com",
      username: "admin",
      first_name: "Example",
      last_name: "Admin",
      full_name: "Example Admin",
      is_active: false,
      is_superuser: true,
      created_at: "2023-03-15T14:45:00+0000",
      updated_at: "2023-03-15T14:45:00+0000",
    },
  ] as Parameters<typeof toUserRows>[0];

  const assignments = [
    { id: "a-1", user_id: "u-1", role_id: "r-staff" },
    { id: "a-2", user_id: "u-1", role_id: "r-admin" },
  ] as Parameters<typeof toUserRows>[2];

  it("joins roles, maps status, and falls back to first+last for the name", () => {
    const rows = toUserRows(users, roles, assignments);

    const grove = rows.find((r) => r.user.id === "u-1");
    expect(grove?.name).toBe("Grove Example07"); // full_name empty → fallback
    expect(grove?.roles).toEqual(["staff", "hr-admin"]);
    expect(grove?.status).toBe("Active");
    expect(grove?.joinedAt).toBeGreaterThan(0);

    const adminRow = rows.find((r) => r.user.id === "u-2");
    expect(adminRow?.name).toBe("Example Admin");
    expect(adminRow?.roles).toEqual([]); // no assignments
    expect(adminRow?.status).toBe("Deactivated");
    expect(adminRow?.isSuperuser).toBe(true);
  });

  it("counts two roles whose names were not loaded as two", () => {
    const [grove] = toUserRows(users, [], assignments);
    expect(grove?.roles).toEqual([
      "Unknown role r-staff",
      "Unknown role r-admin",
    ]);
  });

  it("counts by the role, not by the start of its id, and each role once", () => {
    const start = "3f2b9c1a-0000-4000-8000-00000000000";
    const twins = ["1", "2", "2"].map((end, index) => ({
      id: `a-${index}`,
      role_id: `${start}${end}`,
      user_id: "u-1",
    })) as Parameters<typeof toUserRows>[2];
    expect(toUserRows(users, [], twins)[0]?.roles).toHaveLength(2);
  });

  it("derives filter options from the live role list", () => {
    expect(roleFilterOptions(roles)).toEqual(["All", "staff", "hr-admin"]);
    expect(statusFilterOptions).toEqual(["All", "Active", "Deactivated"]);
  });
});

/** Fill New user completely and press Create user. */
async function createTestPerson({
  page,
  role = "staff",
}: {
  page?: ReactElement;
  role?: string;
} = {}) {
  const view = page ? render(page) : renderUsers();
  await screen.findAllByText("Grove Example07");
  fireEvent.click(screen.getByRole("button", { name: NEW_USER_LABEL }));
  await screen.findByLabelText("First name");
  await screen.findByRole("option", { name: "Forecaster (Senior Supervisor)" });
  for (const [label, value] of [
    ["First name", "Test"],
    ["Last name", "Person"],
    ["Username", "testperson"],
    ["Email", "testperson@example.com"],
    ["Temporary password", "test-password-123"],
    ["Employee number", "MET-TEST"],
    ["Position", "Forecaster (Senior Supervisor)"],
    ["System role", role],
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Create user" }));
  return view;
}

it("closes creation after an account is saved but its role assignment fails", async () => {
  let accountsCreated = 0;
  let assignmentsAttempted = 0;
  server.use(
    http.post(`${BASE}/api/v1/hr/employment/u-partial`, () =>
      HttpResponse.json(
        {
          id: "e-partial",
          user_id: "u-partial",
          organisation_id: "gaa",
          department_id: "dept_met",
          status: "ACTIVE",
        },
        { status: 201 }
      )
    ),
    http.post(`${BASE}/api/v1/auth/users`, () => {
      accountsCreated += 1;
      return HttpResponse.json(
        { ...USERS.data[0], id: "u-partial" },
        { status: 201 }
      );
    }),
    http.post(`${BASE}/api/v1/auth/role-assignments`, () => {
      assignmentsAttempted += 1;
      return HttpResponse.json(
        { detail: "Role service unavailable" },
        { status: 503 }
      );
    })
  );
  await createTestPerson();
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  );
  expect(accountsCreated).toBe(1);
  expect(assignmentsAttempted).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: NEW_USER_LABEL }));
  expect(await screen.findByLabelText("Username")).toHaveValue("");
  expect(screen.getByRole("button", { name: "Create user" })).toBeDisabled();
});

/** Accept the account, then refuse its roles for want of a code; counts both. */
function serveRolesNeedingCode() {
  const calls = { accounts: 0, assignments: 0 };
  server.use(
    http.post(`${BASE}/api/v1/hr/employment/u-partial`, () =>
      HttpResponse.json(
        {
          id: "e-partial",
          user_id: "u-partial",
          organisation_id: "gaa",
          department_id: "dept_met",
          status: "ACTIVE",
        },
        { status: 201 }
      )
    ),
    http.post(`${BASE}/api/v1/auth/users`, () => {
      calls.accounts += 1;
      return HttpResponse.json(
        { ...USERS.data[0], id: "u-partial" },
        { status: 201 }
      );
    }),
    http.post(`${BASE}/api/v1/auth/role-assignments`, () => {
      calls.assignments += 1;
      return HttpResponse.json(
        { detail: "Step-up required", code: "step_up_required" },
        { status: 403 }
      );
    }),
    http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
      HttpResponse.json({ step_up_verified_at: "2026-12-22T10:00:00Z" })
    )
  );
  return calls;
}

/** The dialog closed, and opens again empty with no prompt left over. */
async function expectClosedAndCleared() {
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  );
  fireEvent.click(screen.getByRole("button", { name: NEW_USER_LABEL }));
  expect(await screen.findByLabelText("Username")).toHaveValue("");
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
}

it.each(["Cancel this change", "Cancel", "Close"])(
  "says the account exists, and clears the form, when %s ends the code for its roles",
  async (button) => {
    const info = vi.spyOn(toast, "info");
    const calls = serveRolesNeedingCode();
    await createTestPerson();
    await screen.findByLabelText("Authenticator code");
    // The change is fixed while its code is asked for.
    expect(screen.getByLabelText("System role")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: button }));
    await expectClosedAndCleared();
    expect(info).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("Account created, but its roles were not given.")
    );
    expect(calls).toEqual({ accounts: 1, assignments: 1 });
    info.mockRestore();
  }
);

/** "staff" needs no code, the other role does. Records what is sent. */
function serveSecondRoleNeedingCode() {
  serveRolesNeedingCode();
  const sent: string[] = [];
  let verified = false;
  server.use(
    http.post(ASSIGNMENTS, async ({ request }) => {
      const { role_id: role } = (await request.json()) as { role_id: string };
      sent.push(role);
      return role === "r-staff" || verified
        ? HttpResponse.json({ id: `new-${role}` }, { status: 201 })
        : HttpResponse.json(
            { detail: "Step-up required", code: "step_up_required" },
            { status: 403 }
          );
    }),
    http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () => {
      verified = true;
      return HttpResponse.json({ step_up_verified_at: "2026-12-23T10:00:00Z" });
    })
  );
  return sent;
}

it("gives a new person no role twice when only the second one needs a code", async () => {
  const sent = serveSecondRoleNeedingCode();
  await createTestPerson({ role: "hr-supervisor" });
  fireEvent.change(await screen.findByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // The second one is refused, and sent again after the code. "staff" is not.
  expect(sent).toEqual(["r-staff", "r-sup", "r-sup"]);
});

it("says that not all roles were given when the page is left before the code", async () => {
  const info = vi.spyOn(toast, "info");
  info.mockClear();
  serveSecondRoleNeedingCode();
  const lists = vi.fn();
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () => {
      lists();
      return HttpResponse.json(USERS);
    })
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const page = (
    <QueryClientProvider client={client}>
      <UsersManager />
    </QueryClientProvider>
  );
  const visit = await createTestPerson({ page, role: "hr-supervisor" });
  await screen.findByLabelText("Authenticator code");
  visit.unmount();
  expect(info).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(
      "Account created, but not all of its roles were given."
    )
  );
  // The next visit reads the list again, with the new account in it.
  expect(lists).toHaveBeenCalledOnce();
  render(page);
  await waitFor(() => expect(lists).toHaveBeenCalledTimes(2));
});

it("says not to create the account again when its roles are refused after the code", async () => {
  const error = vi.spyOn(toast, "error");
  const calls = serveRolesNeedingCode();
  await createTestPerson();
  fireEvent.change(await screen.findByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  await expectClosedAndCleared();
  expect(error).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("do not create it again")
  );
  expect(calls).toEqual({ accounts: 1, assignments: 2 });
  error.mockRestore();
});

it("says that the account exists when its roles are refused after the page was left", async () => {
  const error = vi.spyOn(toast, "error");
  const info = vi.spyOn(toast, "info");
  error.mockClear();
  info.mockClear();
  serveRolesNeedingCode();
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = vi.fn();
  server.use(
    http.post(`${BASE}/api/v1/auth/role-assignments`, async () => {
      asked();
      await held;
      return HttpResponse.json(
        { detail: "Step-up required", code: "step_up_required" },
        { status: 403 }
      );
    })
  );
  await createTestPerson();
  await waitFor(() => expect(asked).toHaveBeenCalledOnce());
  cleanup();
  answer();
  await waitFor(() =>
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("do not create it again")
    )
  );
  expect(info).not.toHaveBeenCalled();
  error.mockRestore();
  info.mockRestore();
});

it.each(["users", "roles", "role-assignments"])(
  "explains denied %s access and hides management controls",
  async (resource) => {
    server.use(
      http.get(`${BASE}/api/v1/auth/${resource}`, () =>
        HttpResponse.json(
          { detail: "Insufficient permission" },
          { status: 403 }
        )
      )
    );
    renderUsers();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You do not have permission to manage users. Contact your administrator if you need access."
    );
    expect(
      screen.queryByRole("button", { name: NEW_USER_LABEL })
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Search users")).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  }
);

it("shows a recoverable error instead of an empty directory when loading fails", async () => {
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () =>
      HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
    )
  );
  renderUsers();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Unable to load user management. Please try again."
  );
  expect(
    screen.queryByRole("button", { name: NEW_USER_LABEL })
  ).not.toBeInTheDocument();
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () => HttpResponse.json(USERS))
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    (await screen.findAllByText("Grove Example07")).at(0)
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: NEW_USER_LABEL })).toBeEnabled();
});

/** 101 people: the last one is alone on page 2. */
const MANY = Array.from({ length: 101 }, (_, i) => ({
  ...USERS.data[0],
  id: `m-${i}`,
  email: `member${i}@example.com`,
  username: `member${i}`,
  first_name: "Member",
  last_name: `Number${String(i + 1).padStart(3, "0")}`,
}));

function serveMany(secondPage: () => boolean) {
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get("page"));
      if (page === 2 && !secondPage()) {
        return HttpResponse.json({ detail: "Unavailable" }, { status: 503 });
      }
      return HttpResponse.json({
        data: MANY.slice((page - 1) * 100, page * 100),
        count: MANY.length,
        page,
        size: 100,
      });
    })
  );
}

function search(value: string) {
  fireEvent.change(screen.getByLabelText("Search users"), {
    target: { value },
  });
}

async function openManageDialog(table: HTMLElement) {
  server.use(
    http.get(`${BASE}/api/v1/auth/onboarding/:id`, () =>
      HttpResponse.json({ apps: [] })
    ),
    http.get(`${BASE}/api/v1/hr/employment/:id`, () =>
      HttpResponse.json({ department_id: "dept_met", status: "ACTIVE" })
    )
  );
  const user = userEvent.setup();
  const actions = within(table).getAllByRole("button", { name: OPEN_ACTIONS });
  await user.click(actions[0] as HTMLElement);
  fireEvent.click(await screen.findByText("Manage roles & access"));
  return within(await screen.findByRole("dialog"));
}

it("distinguishes unknown roles from none and warns in both role dialogs", async () => {
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, () =>
      HttpResponse.json({ ...ROLES, data: ROLES.data.slice(0, 1) })
    )
  );
  renderUsers();
  const table = await screen.findByRole("table");
  expect(within(table).getByText("Unknown role r-admin")).toBeInTheDocument();
  expect(within(table).getByText("staff")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: NEW_USER_LABEL }));
  const create = within(await screen.findByRole("dialog"));
  expect(create.getByText("Some roles may be missing.")).toBeInTheDocument();
  fireEvent.click(create.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  const manage = await openManageDialog(table);
  await manage.findByRole("button", { name: "Revoke staff" });
  expect(manage.getByText("Some roles may be missing.")).toBeInTheDocument();
  expect(manage.queryByText("No roles left to add.")).toBeNull();
});

it("refreshes the Role cell when a role is revoked in Manage", async () => {
  let assignments = ROLE_ASSIGNMENTS.data.slice(0, 1);
  server.use(
    http.get(`${BASE}/api/v1/auth/role-assignments`, () =>
      HttpResponse.json({ data: assignments, count: assignments.length })
    ),
    http.delete(`${BASE}/api/v1/auth/role-assignments/a-1`, () => {
      assignments = [];
      return new HttpResponse(null, { status: 204 });
    })
  );
  renderUsers();
  const table = await screen.findByRole("table");
  const cell = within(table).getByRole("cell", { name: "staff" });
  const manage = await openManageDialog(table);
  fireEvent.click(await manage.findByRole("button", { name: "Revoke staff" }));
  await manage.findByRole("checkbox", { name: "staff" });
  await waitFor(() => expect(cell).toHaveTextContent("—"));
});

it("counts and finds the person after the first hundred", async () => {
  serveMany(() => true);
  renderUsers();
  expect(await screen.findByText(ALL_101)).toBeInTheDocument();
  search("Number101");
  expect(screen.getAllByText("Member Number101").at(0)).toBeInTheDocument();
});

it("shows the numbers and the arrows of its page buttons", async () => {
  serveMany(() => true);
  renderUsers();
  await screen.findByText(ALL_101);
  const pages = within(screen.getByRole("navigation", { name: "pagination" }));
  expect(pages.getByRole("link", { name: "1" })).toHaveAttribute(
    "aria-current",
    "page"
  );
  fireEvent.click(pages.getByRole("link", { name: "2" }));
  expect(pages.getByRole("link", { name: "2" })).toHaveAttribute(
    "aria-current",
    "page"
  );
  for (const name of ["Go to previous page", "Go to next page"]) {
    expect(
      pages.getByRole("link", { name }).querySelector("svg")
    ).not.toBeNull();
  }
});

it("says the list is not whole when page 2 fails, and retries", async () => {
  let working = false;
  serveMany(() => working);
  renderUsers();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Not all staff could be loaded."
  );
  expect(screen.getByText(FIRST_100)).toBeInTheDocument();
  search("Number101");
  expect(screen.queryByText("No staff match these filters")).toBeNull();
  expect(
    screen.getAllByText("Not everything is loaded").at(0)
  ).toBeInTheDocument();
  working = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    (await screen.findAllByText("Member Number101")).at(0)
  ).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers every role, past the first hundred", async () => {
  const many = Array.from({ length: 101 }, (_, i) => ({
    ...ROLES.data[0],
    id: `role-${i}`,
    name: `role-${i}`,
  }));
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get("page"));
      return HttpResponse.json({
        data: many.slice((page - 1) * 100, page * 100),
        count: many.length,
      });
    }),
    http.get(`${BASE}/api/v1/auth/role-assignments`, () =>
      HttpResponse.json({
        data: [{ ...ROLE_ASSIGNMENTS.data[0], role_id: "role-100" }],
        count: 1,
      })
    )
  );
  renderUsers();
  expect((await screen.findAllByText("role-100")).at(0)).toBeInTheDocument();
});

const OUT_OF_DATE =
  "The list could not be loaded again, so it may be out of date.";

it("keeps the table and an open Manage when the list cannot be loaded again", async () => {
  let assignments = ROLE_ASSIGNMENTS.data.slice(0, 1);
  let broken = false;
  server.use(
    http.get(ASSIGNMENTS, ({ request }) => {
      const forOne = new URL(request.url).searchParams.has("user_id");
      return broken && !forOne
        ? HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
        : HttpResponse.json({ data: assignments, count: assignments.length });
    }),
    http.delete(`${ASSIGNMENTS}/a-1`, () => {
      assignments = [];
      broken = true;
      return new HttpResponse(null, { status: 204 });
    })
  );
  renderUsers();
  const table = await screen.findByRole("table");
  const manage = await openManageDialog(table);
  fireEvent.click(await manage.findByRole("button", { name: "Revoke staff" }));
  // The page says it too, but nobody can reach the page behind the dialog.
  expect(await manage.findByText(OUT_OF_DATE)).toBeVisible();
  expect(await manage.findByRole("checkbox", { name: "staff" })).toBeVisible();
  expect(table).toBeInTheDocument();
  expect(within(table).getByText("Grove Example07")).toBeInTheDocument();

  broken = false;
  fireEvent.click(manage.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText(OUT_OF_DATE)).toBeNull());
  expect(within(table).queryByText("staff")).toBeNull();
});

it("keeps an open Manage and what it says when its person leaves the table", async () => {
  let working = true;
  serveMany(() => working);
  renderUsers();
  await screen.findByText(ALL_101);
  search("Number101");
  const table = await screen.findByRole("table");
  const manage = await openManageDialog(table);
  server.use(
    http.patch(`${BASE}/api/v1/hr/employment/:id`, () => {
      // From here on the second page of the list cannot be read either.
      working = false;
      return new HttpResponse(null, { status: 502 });
    })
  );
  fireEvent.change(await manage.findByLabelText("Position"), {
    target: { value: "Forecaster" },
  });
  fireEvent.click(manage.getByRole("button", { name: "Save employment" }));
  expect(
    await manage.findByText("Not all staff could be loaded.")
  ).toBeVisible();
  expect(within(table).queryByText("Member Number101")).toBeNull();
  expect(
    manage.getByText("It is not known whether this was saved", { exact: false })
  ).toBeVisible();
  expect(manage.getByLabelText("Position")).toHaveValue("Forecaster");
});

it("does not say that nobody matches while the list may be out of date", async () => {
  let broken = false;
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () =>
      broken
        ? HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
        : HttpResponse.json(USERS)
    ),
    http.patch(`${BASE}/api/v1/hr/employment/:id`, () => {
      broken = true;
      return HttpResponse.json({});
    })
  );
  renderUsers();
  const manage = await openManageDialog(await screen.findByRole("table"));
  fireEvent.change(await manage.findByLabelText("Position"), {
    target: { value: "Forecaster" },
  });
  fireEvent.click(manage.getByRole("button", { name: "Save employment" }));
  await manage.findByText(OUT_OF_DATE);
  fireEvent.click(manage.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  search("Somebody new");
  expect(
    screen.getAllByText("Not everything is loaded").at(0)
  ).toBeInTheDocument();
  expect(screen.queryByText("No staff match these filters")).toBeNull();
  expect(screen.getByText(OUT_OF_DATE)).toBeVisible();
});

it("asks once for the roles that people have when that is refused", async () => {
  const asked = vi.fn();
  server.use(
    http.get(ASSIGNMENTS, () => {
      asked();
      return HttpResponse.json({ detail: "Not allowed" }, { status: 403 });
    })
  );
  // The settings of the portal, which try a failed query once more.
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: 1, retryDelay: 10 } },
        })
      }
    >
      <UsersManager />
    </QueryClientProvider>
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "You do not have permission to manage users."
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(asked).toHaveBeenCalledOnce();
});

const NO_RIGHT = "You do not have permission to manage users.";
const SIGNED_OUT = "Your sign-in has ended. Sign in again to manage users.";

it.each([
  ["users", 403, NO_RIGHT],
  ["roles", 403, NO_RIGHT],
  ["role-assignments", 403, NO_RIGHT],
  ["users", 401, SIGNED_OUT],
  ["roles", 401, SIGNED_OUT],
  ["role-assignments", 401, SIGNED_OUT],
])(
  "never shows the old rows again after the %s were refused with %i, also on the next visit",
  async (list, refusal, words) => {
    let status = 200;
    server.use(
      http.get(`${BASE}/api/v1/auth/${list}`, () => {
        if (status !== 200) {
          return HttpResponse.json({ detail: "No" }, { status });
        }
        const lists = { "role-assignments": ROLE_ASSIGNMENTS, roles: ROLES };
        return HttpResponse.json(lists[list as keyof typeof lists] ?? USERS);
      })
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: 0, retryDelay: 0 } },
    });
    const page = (
      <QueryClientProvider client={client}>
        <UsersManager />
      </QueryClientProvider>
    );
    async function readAgain(next: number) {
      status = next;
      await act(async () => {
        await client.invalidateQueries();
        // The library tells the page a moment after the answer.
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    const visit = render(page);
    await screen.findAllByText("Grove Example07");
    await readAgain(refusal);
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    await readAgain(503);
    expect(screen.queryByText("Grove Example07")).toBeNull();
    // A change that ends only now does not bring them back either.
    act(() => rememberUser(client, USERS.data[0] as unknown as UserPublic));
    expect(screen.queryByText("Grove Example07")).toBeNull();
    visit.unmount();
    render(page);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByText("Grove Example07")).toBeNull();
    await readAgain(200);
    expect(
      (await screen.findAllByText("Grove Example07")).at(0)
    ).toBeInTheDocument();
  }
);

it("takes the table away too when the roles of the person in Manage are refused", async () => {
  let refused = false;
  server.use(
    http.get(ASSIGNMENTS, ({ request }) => {
      if (!refused) return HttpResponse.json(ROLE_ASSIGNMENTS);
      // The table is asked in the same moment, and only fails.
      const forOne = new URL(request.url).searchParams.has("user_id");
      return HttpResponse.json(
        { detail: "No" },
        { status: forOne ? 403 : 503 }
      );
    }),
    http.delete(`${ASSIGNMENTS}/a-1`, () => {
      refused = true;
      return new HttpResponse(null, { status: 204 });
    })
  );
  renderUsers();
  const manage = await openManageDialog(await screen.findByRole("table"));
  fireEvent.click(await manage.findByRole("button", { name: "Revoke staff" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(NO_RIGHT)
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Grove Example07")).toBeNull();
});

const NOT_SENT =
  "staff was not assigned: Manage was closed before it was sent. hr-supervisor was not assigned: Manage was closed before it was sent.";

/**
 * Two roles are ticked and Assign is pressed. From then on every read of the staff lists
 * waits, and is refused after `answer`. The settings are those of the portal.
 */
async function assignWithAHeldLook() {
  let holding = false;
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const looked = vi.fn();
  const given = vi.fn();
  async function orRefused(list: object) {
    if (!holding) return HttpResponse.json(list);
    looked();
    await held;
    return HttpResponse.json({ detail: "No" }, { status: 403 });
  }
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () => orRefused(USERS)),
    http.get(`${BASE}/api/v1/auth/roles`, () => orRefused(ROLES)),
    http.get(ASSIGNMENTS, () => orRefused({ data: [], count: 0 })),
    http.post(ASSIGNMENTS, () => {
      given();
      return HttpResponse.json({ id: "a-9" }, { status: 201 });
    })
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const page = (
    <QueryClientProvider client={client}>
      <UsersManager />
    </QueryClientProvider>
  );
  const visit = render(page);
  const manage = await openManageDialog(await screen.findByRole("table"));
  fireEvent.click(await manage.findByRole("checkbox", { name: "staff" }));
  fireEvent.click(manage.getByRole("checkbox", { name: "hr-supervisor" }));
  const assign = manage.getByRole("button", { name: "Assign" });
  await waitFor(() => expect(assign).toBeEnabled());
  holding = true;
  fireEvent.click(assign);
  await waitFor(() => expect(looked).toHaveBeenCalledOnce());
  return { answer, given, looked, page, visit };
}

it("ends the page when the look before a role is given is refused, and sends no role", async () => {
  const error = vi.spyOn(toast, "error");
  const { answer, given } = await assignWithAHeldLook();
  answer();
  await waitFor(() =>
    expect(screen.queryByRole("alert")).toHaveTextContent(NO_RIGHT)
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Grove Example07")).toBeNull();
  await waitFor(() =>
    expect(error).toHaveBeenCalledWith(expect.stringContaining(NOT_SENT))
  );
  expect(given).not.toHaveBeenCalled();
  error.mockRestore();
});

it("shows nothing old on the next visit when that look is refused after the page was left", async () => {
  const error = vi.spyOn(toast, "error");
  const { answer, looked, page, visit } = await assignWithAHeldLook();
  visit.unmount();
  answer();
  await waitFor(() =>
    expect(error).toHaveBeenCalledWith(expect.stringContaining(NOT_SENT))
  );
  expect(looked).toHaveBeenCalledOnce();
  render(page);
  expect(screen.queryByText("Grove Example07")).toBeNull();
  await waitFor(() =>
    expect(screen.queryByRole("alert")).toHaveTextContent(NO_RIGHT)
  );
  error.mockRestore();
});

it("ends the next visit too when that look is refused only then", async () => {
  const { answer, page, visit } = await assignWithAHeldLook();
  visit.unmount();
  render(page);
  await screen.findByRole("table");
  answer();
  await waitFor(() =>
    expect(screen.queryByRole("alert")).toHaveTextContent(NO_RIGHT)
  );
  expect(screen.queryByText("Grove Example07")).toBeNull();
});

it("keeps nothing about one person when the table is refused", async () => {
  let answer: "all" | "none" | "table" = "all";
  server.use(
    http.get(ASSIGNMENTS, ({ request }) => {
      const forOne = new URL(request.url).searchParams.has("user_id");
      if (answer === "none") {
        return HttpResponse.json({ detail: "No" }, { status: 403 });
      }
      return answer === "table" && forOne
        ? HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
        : HttpResponse.json(ROLE_ASSIGNMENTS);
    })
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  const page = (
    <QueryClientProvider client={client}>
      <UsersManager />
    </QueryClientProvider>
  );
  const visit = render(page);
  const manage = await openManageDialog(await screen.findByRole("table"));
  await manage.findByRole("button", { name: "Revoke staff" });
  fireEvent.click(manage.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  client.setQueryData(["another page"], "kept");
  answer = "none";
  await act(() => client.invalidateQueries());
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(NO_RIGHT)
  );
  expect(client.getQueryData(["another page"])).toBe("kept");
  visit.unmount();

  // The right is back, and the roles of this person cannot be read.
  answer = "table";
  render(page);
  const again = await openManageDialog(await screen.findByRole("table"));
  expect(
    await again.findByText("The roles this person has could not be loaded.")
  ).toBeVisible();
  expect(again.queryByRole("button", { name: "Revoke staff" })).toBeNull();
});

it("has dropped every staff list already when the page hears of a refusal", async () => {
  const client = new QueryClient();
  client.setQueryData(authGetUsersQueryKey({}), USERS);
  client.setQueryData(
    authGetRoleAssignmentsQueryKey({ query: { user_id: "u-1" } }),
    ROLE_ASSIGNMENTS
  );
  client.setQueryData(["another page"], "kept");
  const heard = vi.fn();
  function Page() {
    useStaffRefusal((refusal) => {
      const left = client.getQueryCache().getAll();
      heard(
        refusal,
        left.map(({ queryKey }) => queryKey)
      );
    });
    return null;
  }
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  );
  await expect(
    client.fetchQuery({
      queryKey: authGetRolesQueryKey({}),
      queryFn: () =>
        Promise.reject(Object.assign(new Error("No"), { status: 403 })),
      retry: false,
    })
  ).rejects.toThrow("No");
  expect(heard.mock.calls).toEqual([[403, [["another page"]]]]);
});

it("warns in New user when the roles could not be read again", async () => {
  let broken = false;
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, () =>
      broken
        ? HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
        : HttpResponse.json(ROLES)
    )
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <UsersManager />
    </QueryClientProvider>
  );
  await screen.findAllByText("Grove Example07");
  broken = true;
  await act(() => client.invalidateQueries());
  await screen.findByText(OUT_OF_DATE);
  fireEvent.click(screen.getByRole("button", { name: NEW_USER_LABEL }));
  const create = within(await screen.findByRole("dialog"));
  expect(create.getByText("Some roles may be missing.")).toBeInTheDocument();
});

it("gives the keyboard back to the row when Manage closes", async () => {
  renderUsers();
  const table = await screen.findByRole("table");
  const manage = await openManageDialog(table);
  await manage.findByRole("button", { name: "Revoke staff" });
  fireEvent.click(manage.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const [actions] = within(table).getAllByRole("button", {
    name: OPEN_ACTIONS,
  });
  await waitFor(() => expect(actions).toHaveFocus());
});

it("shows the new state of an account when the list cannot be read again", async () => {
  let broken = false;
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () =>
      broken
        ? HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
        : HttpResponse.json(USERS)
    ),
    http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
      broken = true;
      return HttpResponse.json({ ...USERS.data[0], is_active: false });
    })
  );
  renderUsers();
  const table = await screen.findByRole("table");
  // One of the three is deactivated already.
  expect(within(table).getAllByText("Deactivated")).toHaveLength(1);
  const manage = await openManageDialog(table);
  fireEvent.click(
    await manage.findByRole("button", { name: "Deactivate account" })
  );
  expect(await manage.findByText(OUT_OF_DATE)).toBeVisible();
  expect(
    manage.getByRole("button", { name: "Reactivate account" })
  ).toBeVisible();
  expect(within(table).getAllByText("Deactivated")).toHaveLength(2);
});

it("closes Manage, and says why, when the whole list comes without its person", async () => {
  const said = vi.spyOn(toast, "info");
  said.mockClear();
  let moved = false;
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () =>
      HttpResponse.json(
        moved ? { ...USERS, count: 2, data: USERS.data.slice(1) } : USERS
      )
    ),
    http.patch(`${BASE}/api/v1/hr/employment/:id`, () => {
      // Into a department that this manager does not have.
      moved = true;
      return HttpResponse.json({});
    })
  );
  renderUsers();
  const table = await screen.findByRole("table");
  const manage = await openManageDialog(table);
  fireEvent.change(await manage.findByLabelText("Position"), {
    target: { value: "Forecaster" },
  });
  fireEvent.click(manage.getByRole("button", { name: "Save employment" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(said).toHaveBeenCalledExactlyOnceWith(
    "gexample07 is not in your staff list any more, so Manage was closed.",
    { id: "manage-closed" }
  );
  // The next person can be opened as always.
  const next = await openManageDialog(table);
  expect(await next.findByLabelText("Position")).toBeVisible();
});

it("shows the new state of an account that the list does not bring any more", async () => {
  let working = true;
  serveMany(() => working);
  renderUsers();
  await screen.findByText(ALL_101);
  search("Number101");
  const table = await screen.findByRole("table");
  const manage = await openManageDialog(table);
  server.use(
    http.patch(`${BASE}/api/v1/hr/employment/:id`, () => {
      working = false;
      return HttpResponse.json({});
    }),
    http.patch(`${BASE}/api/v1/auth/users/:id`, () =>
      HttpResponse.json({ ...MANY[100], is_active: false })
    )
  );
  // This save works, and the list that is read after it comes without page 2.
  fireEvent.change(await manage.findByLabelText("Position"), {
    target: { value: "Forecaster" },
  });
  fireEvent.click(manage.getByRole("button", { name: "Save employment" }));
  await manage.findByText("Not all staff could be loaded.");
  await waitFor(() =>
    expect(
      manage.getByRole("button", { name: "Deactivate account" })
    ).toBeEnabled()
  );
  fireEvent.click(manage.getByRole("button", { name: "Deactivate account" }));
  const reactivate = await manage.findByRole("button", {
    name: "Reactivate account",
  });
  // Also once the list was read again, still without page 2.
  await waitFor(() => expect(reactivate).toBeEnabled());
  expect(reactivate).toBeVisible();
});

it("fills the Role cell when the account of a row is reactivated", async () => {
  let active = false;
  server.use(
    http.get(ASSIGNMENTS, () =>
      HttpResponse.json({
        data: [
          {
            ...ROLE_ASSIGNMENTS.data[0],
            is_effective: active,
            user_id: "u-3",
          },
        ],
        count: 1,
      })
    ),
    http.patch(`${BASE}/api/v1/auth/users/u-3`, () => {
      active = true;
      return HttpResponse.json({ ...USERS.data[2], is_active: true });
    })
  );
  renderUsers();
  const table = await screen.findByRole("table");
  expect(within(table).queryByText("staff")).toBeNull();
  const user = userEvent.setup();
  const actions = within(table).getAllByRole("button", { name: OPEN_ACTIONS });
  await user.click(actions[2] as HTMLElement);
  fireEvent.click(await screen.findByText("Reactivate account"));
  expect(await within(table).findByText("staff")).toBeInTheDocument();
});

it("shows in Manage what the list says about its person now", async () => {
  let active = true;
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () =>
      HttpResponse.json({
        ...USERS,
        data: [{ ...USERS.data[0], is_active: active }],
        count: 1,
      })
    ),
    http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
      active = false;
      return HttpResponse.json({ ...USERS.data[0], is_active: active });
    })
  );
  renderUsers();
  const manage = await openManageDialog(await screen.findByRole("table"));
  fireEvent.click(
    await manage.findByRole("button", { name: "Deactivate account" })
  );
  expect(
    await manage.findByRole("button", { name: "Reactivate account" })
  ).toBeVisible();
});

it("keeps the keyboard on Try again while a failed first load is read again", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let reads = 0;
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, async () => {
      reads += 1;
      // Each load reads page 1 twice before it gives up.
      if (reads <= 2) {
        return HttpResponse.json({ detail: "Unavailable" }, { status: 503 });
      }
      await held;
      return HttpResponse.json(USERS);
    })
  );
  renderUsers();
  const button = await screen.findByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(reads).toBe(3));
  expect(button).toHaveFocus();
  expect(screen.getByText("Loading the list again.")).toBeVisible();
  answer();
  expect(
    (await screen.findAllByText("Grove Example07")).at(0)
  ).toBeInTheDocument();
});
