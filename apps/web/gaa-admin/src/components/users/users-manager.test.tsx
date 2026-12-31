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
import UsersPage from "@/app/(admin)/users/page";
import { rememberUser, useAllRoles } from "./use-all-pages";
import { UsersManager } from "./users-manager";
import {
  roleFilterOptions,
  statusFilterOptions,
  toUserRows,
} from "./users-row";

const actor = vi.hoisted(() => ({ is_superuser: true }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => actor }));
const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/auth-config", () => ({
  getAuthAppUrl: () => "https://auth.example",
}));
vi.mock("@/lib/switched-on", () => ({ switchedOn: async () => new Set() }));

const BASE = "http://localhost";
const ASSIGNMENTS = `${BASE}/api/v1/auth/role-assignments`;
const UNREADABLE = "Unable to load this account. Open it again from Users.";
const NEW_ACCOUNT = "New account without email";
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
  describe("opened to approve one person", () => {
    const person = {
      ...USERS.data[0],
      id: "00000000-0000-4000-8000-000000000042",
      email: "pending@example.com",
      registration_pending: true,
    };
    const refused = "This person's details have changed since the page loaded.";
    const saved = "Staff access approved.";

    async function open(read: () => Response) {
      const sent = vi.fn();
      router.replace.mockClear();
      server.use(
        http.get(`${BASE}/api/v1/auth/users/${person.id}`, read),
        http.get(`${BASE}/api/v1/hr/organisations`, () =>
          HttpResponse.json([{ id: "gaa", name: "GAA" }])
        ),
        http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
          HttpResponse.json([
            {
              id: "GRADE_ONE",
              department_id: "dept_met",
              label: "Officer",
              is_active: true,
            },
          ])
        )
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const page = async (approve?: string) => (
        <QueryClientProvider client={queryClient}>
          {await UsersPage({ searchParams: Promise.resolve({ approve }) })}
        </QueryClientProvider>
      );
      const view = render(await page(person.id));
      const dialog = within(await screen.findByRole("dialog"));
      const answer = (reply: () => Response) =>
        server.use(
          http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
            sent(await request.json());
            return reply();
          })
        );
      const approve = async () => {
        fireEvent.change(await dialog.findByLabelText("Department and grade"), {
          target: { value: "GRADE_ONE" },
        });
        fireEvent.click(dialog.getByRole("button", { name: "Approve staff" }));
      };
      return { answer, approve, dialog, page, sent, view };
    }

    it("refuses when the address changes after the form opens", async () => {
      const { answer, approve, dialog, sent } = await open(() =>
        HttpResponse.json(person)
      );
      answer(() => HttpResponse.json({ detail: refused }, { status: 409 }));
      expect(await dialog.findByText(person.email)).toBeVisible();
      expect(dialog.queryByLabelText("Email address")).toBeNull();
      await approve();

      expect(await dialog.findByRole("alert")).toHaveTextContent(refused);
      expect(sent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          email: person.email,
          expected_user_id: person.id,
        })
      );
    });

    it("offers nothing to save for somebody who no longer waits", async () => {
      const { dialog } = await open(() =>
        HttpResponse.json({ ...person, registration_pending: false })
      );

      expect(await dialog.findByRole("status")).toHaveTextContent(
        `${person.email} is not waiting for approval.`
      );
      expect(
        dialog.queryByRole("button", { name: "Approve staff" })
      ).toBeNull();
      expect(dialog.queryByLabelText("Department and grade")).toBeNull();
    });

    it("keeps the answer when the person can't be read again after saving", async () => {
      let reads = 0;
      const { answer, approve, dialog } = await open(() => {
        reads += 1;
        return reads === 1
          ? HttpResponse.json(person)
          : HttpResponse.json({ detail: "Down" }, { status: 503 });
      });
      answer(() => HttpResponse.json({ message: saved }));
      await approve();

      expect(await dialog.findByText(`Done. ${saved}`)).toBeVisible();
      await waitFor(() => expect(reads).toBeGreaterThan(1));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(dialog.getByText(`Done. ${saved}`)).toBeVisible();
      expect(dialog.queryByText(UNREADABLE)).toBeNull();
    });

    it("takes the person out of the address when it closes, and opens again by the same link", async () => {
      const { dialog, page, view } = await open(() =>
        HttpResponse.json(person)
      );
      await dialog.findByText(person.email);
      fireEvent.click(dialog.getByRole("button", { name: "Close" }));
      expect(router.replace).toHaveBeenCalledExactlyOnceWith("/users", {
        scroll: false,
      });

      view.rerender(await page());
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByRole("button", { name: "Add staff" })).toBeEnabled();
      view.rerender(await page(person.id));
      const again = within(await screen.findByRole("dialog"));
      expect(await again.findByText(person.email)).toBeVisible();
    });
  });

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
    expect(screen.queryByRole("button", { name: NEW_ACCOUNT })).toBeNull();
    expect(screen.getByRole("button", { name: "Add staff" })).toBeEnabled();
  });

  it("names a button that is there when nobody is listed yet", async () => {
    server.use(
      http.get(`${BASE}/api/v1/auth/users`, () =>
        HttpResponse.json({ ...USERS, data: [], count: 0 })
      )
    );
    renderUsers();
    expect(
      (
        await screen.findAllByText("Add the first person with Add staff", {
          exact: false,
        })
      ).at(0)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add staff" })).toBeEnabled();
    expect(screen.getByRole("button", { name: NEW_ACCOUNT })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "New user" })).toBeNull();
  });

  it("gives the two filters and the page size a name for a screen reader", async () => {
    renderUsers();
    expect(await screen.findByRole("combobox", { name: "Role" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Status" })).toBeVisible();
    expect(
      screen.getByRole("combobox", { name: "Rows per page" })
    ).toBeVisible();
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
      screen.queryByRole("button", { name: NEW_ACCOUNT })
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
    screen.queryByRole("button", { name: NEW_ACCOUNT })
  ).not.toBeInTheDocument();
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () => HttpResponse.json(USERS))
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    (await screen.findAllByText("Grove Example07")).at(0)
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: NEW_ACCOUNT })).toBeEnabled();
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

it("distinguishes unknown roles from none and warns in Manage", async () => {
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, () =>
      HttpResponse.json({ ...ROLES, data: ROLES.data.slice(0, 1) })
    )
  );
  renderUsers();
  const table = await screen.findByRole("table");
  expect(within(table).getByText("Unknown role r-admin")).toBeInTheDocument();
  expect(within(table).getByText("staff")).toBeInTheDocument();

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

const AUTHENTICATOR_REQUIRED = "Sign in again with your authenticator code.";

it("keeps a refused change and its draft visible when staff list reads also need two-step sign-in", async () => {
  server.use(
    http.patch(`${BASE}/api/v1/hr/employment/:id`, () =>
      HttpResponse.json({ detail: AUTHENTICATOR_REQUIRED }, { status: 403 })
    )
  );
  const { client, visit } = portal();
  visit(<UsersManager />);
  const table = await screen.findByRole("table");
  const manage = await openManageDialog(table);
  const position = await manage.findByLabelText("Position");
  fireEvent.change(position, { target: { value: "Forecaster" } });
  fireEvent.click(manage.getByRole("button", { name: "Save employment" }));
  await manage.findByText(AUTHENTICATOR_REQUIRED, { exact: false });

  const reads = vi.fn();
  for (const list of ["users", "roles", "role-assignments"]) {
    server.use(
      http.get(`${BASE}/api/v1/auth/${list}`, () => {
        reads(list);
        return HttpResponse.json(
          { detail: AUTHENTICATOR_REQUIRED },
          { status: 403 }
        );
      })
    );
  }
  await act(async () => {
    await Promise.all(
      STAFF_LISTS.map((queryKey) => client.invalidateQueries({ queryKey }))
    );
  });
  expect(await manage.findByText(OUT_OF_DATE)).toBeVisible();
  expect(
    manage.getByText("To load the staff lists, sign in with", { exact: false })
  ).toBeVisible();
  act(() => client.getQueryCache().onOnline());
  expect(client.isFetching()).toBe(0);
  expect(reads.mock.calls.flat().sort()).toEqual([
    "role-assignments",
    "role-assignments",
    "roles",
    "users",
  ]);
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(position).toHaveValue("Forecaster");
  expect(
    manage.getByText(AUTHENTICATOR_REQUIRED, { exact: false })
  ).toBeVisible();
  expect(table).toBeInTheDocument();
  expect(screen.queryByText("No staff yet")).toBeNull();
  expect(screen.queryByText(NO_RIGHT, { exact: false })).toBeNull();
});

it.each([
  [AUTHENTICATOR_REQUIRED, "sign in with your authenticator code"],
  ["Set up two-step verification first.", "set up two-step verification"],
])(
  "shows the two-step notice when the first staff list read says %s",
  async (detail, message) => {
    const asked = vi.fn();
    server.use(
      http.get(ASSIGNMENTS, () => {
        asked();
        return HttpResponse.json({ detail }, { status: 403 });
      })
    );
    renderUsers();
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/signin"
    );
    expect(asked).toHaveBeenCalledOnce();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("No staff yet")).toBeNull();
  }
);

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

const STAFF_LISTS = [
  authGetUsersQueryKey({}),
  authGetRolesQueryKey({}),
  authGetRoleAssignmentsQueryKey({}),
];

/** The query library as the portal sets it: what was read counts as new for a minute. */
function portal() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  return {
    client,
    /** The staff lists that the cache still holds, for the table and for each person. */
    kept: () =>
      STAFF_LISTS.flatMap((queryKey) =>
        client.getQueriesData({ queryKey })
      ).filter(([, data]) => data !== undefined),
    visit: (page: ReactElement) =>
      render(<QueryClientProvider client={client}>{page}</QueryClientProvider>),
  };
}

it.each([
  ["users", 403, NO_RIGHT],
  ["roles", 403, NO_RIGHT],
  ["role-assignments", 403, NO_RIGHT],
  ["users", 401, SIGNED_OUT],
  ["roles", 401, SIGNED_OUT],
  ["role-assignments", 401, SIGNED_OUT],
])(
  "ends the page when the %s are refused with %i, and keeps none of its lists",
  async (list, refusal, words) => {
    let refused = false;
    server.use(
      http.get(`${BASE}/api/v1/auth/${list}`, () => {
        if (refused) {
          return HttpResponse.json({ detail: "No" }, { status: refusal });
        }
        const lists = { "role-assignments": ROLE_ASSIGNMENTS, roles: ROLES };
        return HttpResponse.json(lists[list as keyof typeof lists] ?? USERS);
      })
    );
    const { client, kept, visit } = portal();
    visit(<UsersManager />);
    await screen.findAllByText("Grove Example07");
    expect(kept()).toHaveLength(3);
    const remember = rememberUser(client);
    refused = true;
    await act(() => client.invalidateQueries());
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(words)
    );
    expect(screen.queryByText("Grove Example07")).toBeNull();
    await waitFor(() => expect(kept()).toEqual([]));
    // A change that ends only now does not bring them back either.
    act(() => remember(USERS.data[0] as unknown as UserPublic, "is_active"));
    expect(kept()).toEqual([]);
  }
);

it("reads the lists anew on every visit, whatever was refused in between", async () => {
  let roles = 200;
  let people = 200;
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, () =>
      HttpResponse.json(ROLES, { status: roles })
    ),
    http.get(`${BASE}/api/v1/auth/users`, () =>
      HttpResponse.json(USERS, { status: people })
    )
  );
  const { kept, visit } = portal();
  const first = visit(<UsersManager />);
  const manage = await openManageDialog(await screen.findByRole("table"));
  await manage.findByRole("button", { name: "Revoke staff" });
  expect(kept()).toHaveLength(4);
  first.unmount();
  await waitFor(() => expect(kept()).toEqual([]));

  // HR setup reads the roles as well, and may not any more.
  function HrSetup() {
    return <p>roles: {useAllRoles().error?.status}</p>;
  }
  roles = 403;
  const other = visit(<HrSetup />);
  await screen.findByText("roles: 403");
  other.unmount();

  // Back on the page, nobody can say who may be seen: so nobody is.
  roles = 200;
  people = 503;
  visit(<UsersManager />);
  expect(screen.queryByText("Grove Example07")).toBeNull();
  await waitFor(() =>
    expect(screen.queryByRole("alert")).toHaveTextContent(
      "Unable to load user management."
    )
  );
  expect(screen.queryByText("Grove Example07")).toBeNull();
});

it("reads the lists anew also when the page comes back in the same moment", async () => {
  let refused = false;
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () =>
      HttpResponse.json(USERS, { status: refused ? 403 : 200 })
    )
  );
  const { visit } = portal();
  const first = visit(<UsersManager />);
  await screen.findByRole("table");
  refused = true;
  first.unmount();
  visit(<UsersManager />);
  await waitFor(() =>
    expect(screen.queryByRole("alert")).toHaveTextContent(NO_RIGHT)
  );
  expect(screen.queryByText("Grove Example07")).toBeNull();
});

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

it("keeps roles selected and stops the batch when the check before assigning needs two-step sign-in", async () => {
  let refused = false;
  const checked = vi.fn();
  const given = vi.fn();
  server.use(
    http.get(ASSIGNMENTS, () => {
      if (!refused) return HttpResponse.json({ data: [], count: 0 });
      checked();
      return HttpResponse.json(
        { detail: AUTHENTICATOR_REQUIRED },
        { status: 403 }
      );
    }),
    http.post(ASSIGNMENTS, () => {
      given();
      return HttpResponse.json({ id: "a-9" }, { status: 201 });
    })
  );
  renderUsers();
  const manage = await openManageDialog(await screen.findByRole("table"));
  const staff = await manage.findByRole("checkbox", { name: "staff" });
  const supervisor = manage.getByRole("checkbox", { name: "hr-supervisor" });
  fireEvent.click(staff);
  fireEvent.click(supervisor);
  const assign = manage.getByRole("button", { name: "Assign" });
  await waitFor(() => expect(assign).toBeEnabled());
  refused = true;
  fireEvent.click(assign);
  expect(
    await screen.findByText(`staff was not assigned: ${AUTHENTICATOR_REQUIRED}`)
  ).toBeVisible();
  expect(staff).toBeChecked();
  expect(supervisor).toBeChecked();
  expect(checked).toHaveBeenCalledOnce();
  expect(given).not.toHaveBeenCalled();
});

it("ends the page when only the look before a role is given is refused, and sends no role", async () => {
  let refuseNext = false;
  const given = vi.fn();
  server.use(
    http.get(ASSIGNMENTS, () => {
      if (!refuseNext) return HttpResponse.json({ data: [], count: 0 });
      refuseNext = false;
      return HttpResponse.json({ detail: "No" }, { status: 403 });
    }),
    http.post(ASSIGNMENTS, () => {
      given();
      return HttpResponse.json({ id: "a-9" }, { status: 201 });
    })
  );
  const error = vi.spyOn(toast, "error");
  const { kept, visit } = portal();
  visit(<UsersManager />);
  const manage = await openManageDialog(await screen.findByRole("table"));
  fireEvent.click(await manage.findByRole("checkbox", { name: "staff" }));
  fireEvent.click(manage.getByRole("checkbox", { name: "hr-supervisor" }));
  const assign = manage.getByRole("button", { name: "Assign" });
  await waitFor(() => expect(assign).toBeEnabled());
  refuseNext = true;
  fireEvent.click(assign);
  await waitFor(() =>
    expect(screen.queryByRole("alert")).toHaveTextContent(NO_RIGHT)
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Grove Example07")).toBeNull();
  await waitFor(() => expect(kept()).toEqual([]));
  await waitFor(() =>
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(
        "staff was not assigned: Manage was closed before it was sent. hr-supervisor was not assigned: Manage was closed before it was sent."
      )
    )
  );
  expect(given).not.toHaveBeenCalled();
  error.mockRestore();
});

it("shows the saved CMS access again although the list could not be read since", async () => {
  let broken = false;
  const [person] = USERS.data;
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () =>
      HttpResponse.json(USERS, { status: broken ? 503 : 200 })
    ),
    http.get(`${BASE}/api/v1/auth/users/u-1`, () => HttpResponse.json(person)),
    http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
      broken = true;
      return HttpResponse.json({ ...person, cms_access: "writer" });
    })
  );
  renderUsers();
  const table = await screen.findByRole("table");
  const manage = await openManageDialog(table);
  fireEvent.change(
    await manage.findByRole("combobox", { name: "CMS access" }),
    { target: { value: "writer" } }
  );
  fireEvent.click(manage.getByRole("button", { name: "Save CMS access" }));
  await manage.findByText(OUT_OF_DATE);
  fireEvent.click(manage.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const again = await openManageDialog(table);
  expect(
    await again.findByRole("combobox", { name: "CMS access" })
  ).toHaveValue("writer");
});

it("takes a CMS change as made when only its answer was lost", async () => {
  const said = vi.spyOn(toast, "success");
  said.mockClear();
  const [person] = USERS.data;
  let stored = "none";
  server.use(
    http.get(`${BASE}/api/v1/auth/users`, () =>
      HttpResponse.json({
        ...USERS,
        data: [{ ...person, cms_access: stored }, ...USERS.data.slice(1)],
      })
    ),
    http.get(`${BASE}/api/v1/auth/users/u-1`, () =>
      HttpResponse.json({ ...person, cms_access: stored })
    ),
    http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
      stored = "publisher";
      return new HttpResponse(null, { status: 502 });
    })
  );
  renderUsers();
  const table = await screen.findByRole("table");
  const manage = await openManageDialog(table);
  fireEvent.change(
    await manage.findByRole("combobox", { name: "CMS access" }),
    { target: { value: "publisher" } }
  );
  fireEvent.click(manage.getByRole("button", { name: "Save CMS access" }));
  await waitFor(() =>
    expect(said).toHaveBeenCalledExactlyOnceWith(
      "CMS access of gexample07 updated. They must sign in to the CMS again."
    )
  );
  expect(manage.queryByRole("alert")).toBeNull();
  fireEvent.click(manage.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const again = await openManageDialog(table);
  expect(
    await again.findByRole("combobox", { name: "CMS access" })
  ).toHaveValue("publisher");
});

it("warns in Manage when the roles could not be read again", async () => {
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
  const manage = await openManageDialog(screen.getByRole("table"));
  expect(manage.getByText("Some roles may be missing.")).toBeInTheDocument();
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
