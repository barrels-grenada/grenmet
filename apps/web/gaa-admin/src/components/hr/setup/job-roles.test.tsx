import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { AddStaffForm } from "./add-staff-form";
import { JobRolesPerson } from "./job-roles-person";
import { JobRolesSetup } from "./job-roles-setup";
import { JobRolesSwitch } from "./job-roles-switch";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
const actor = vi.hoisted(() => ({ is_superuser: true }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => actor }));

const BASE = "http://localhost";
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PERSON = id(99);
const HIGH_RISK = /High risk: Approve an alert/u;
const PREVIEW = /This is a preview/u;
const COVERED = /Adds nothing for someone with approver/u;
const VERIFY_FIRST = /untick the roles/u;

const role = (n: number, name: string, extra: object = {}) => ({
  role_id: id(n),
  name,
  description: null,
  reach: "department",
  high_risk: false,
  high_risk_permissions: [],
  ask_first: false,
  from_job: null,
  covered_by: [],
  ...extra,
});
const writer = role(1, "writer");
const approver = role(2, "approver", {
  ask_first: true,
  high_risk: true,
  high_risk_permissions: ["Approve an alert"],
});
const junior = role(3, "junior");
const plan = (grade: string, extra: object = {}) => ({
  grade_id: grade,
  grade_label: grade,
  department_id: "met",
  configured: true,
  blocked: null,
  add: [],
  remove: [],
  keep: [],
  review: [],
  ends_with_move: [],
  membership_roles: [],
  ...extra,
});
const grades = ["SENIOR", "JUNIOR"].map((code, index) => ({
  id: code,
  department_id: "met",
  code,
  label: code,
  rank: index + 1,
  is_active: true,
}));

const plans = new Map<string, object>();
const planReads: string[] = [];
const sent: { body: unknown; path: string }[] = [];
const keep = async (request: Request) =>
  sent.push({
    body: await request.json(),
    path: new URL(request.url).pathname,
  });
const server = setupServer(
  http.get(`${BASE}/api/v1/auth/roles`, () =>
    HttpResponse.json({
      data: [
        { id: id(1), name: "writer" },
        { id: id(2), name: "approver" },
        { id: id(3), name: "junior" },
        { id: id(4), name: "other" },
      ],
      count: 4,
    })
  ),
  http.get(`${BASE}/api/v1/hr/setup/job-roles/plan`, ({ request }) => {
    const grade = new URL(request.url).searchParams.get("grade_id") ?? "";
    planReads.push(grade);
    return HttpResponse.json(plans.get(grade) ?? plan(grade));
  }),
  http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
    await keep(request);
    return HttpResponse.json({
      user_id: PERSON,
      email: "new@example.com",
      account_created: false,
      approved: true,
      department_id: "met",
      grade_id: "SENIOR",
      roles_granted: [],
      roles_already_held: [],
      email_sent: true,
      message: "Added.",
    });
  }),
  http.post(
    `${BASE}/api/v1/hr/setup/staff/:id/job-roles`,
    async ({ request }) => {
      await keep(request);
      return HttpResponse.json({ added: ["writer"], removed: ["junior"] });
    }
  )
);
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  actor.is_superuser = true;
  plans.clear();
  planReads.length = 0;
  sent.length = 0;
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function show(children: ReactNode, on = true) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <JobRolesSwitch on={on}>{children}</JobRolesSwitch>
    </QueryClientProvider>
  );
}
const addStaff = () => (
  <AddStaffForm
    checkIn="Users"
    email="new@example.com"
    grades={grades}
    organisationId="gaa"
  />
);
const choose = (grade: string) =>
  fireEvent.change(screen.getByLabelText("Department and grade"), {
    target: { value: grade },
  });
/** The job's own list is on the page; until then the same role is among the others. */
const suggestions = () =>
  screen.findByRole("group", { name: "Suggested for this job" });
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Add staff" }));

it("ticks what the job suggests and never a high-risk role", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer, approver] }));
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  expect(screen.getByRole("checkbox", { name: "writer" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "approver" })).not.toBeChecked();
  expect(screen.getByText(HIGH_RISK)).toBeInTheDocument();
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ role_ids: [id(1)] });
});

it("sends what the person decided instead of what the job suggests", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer, approver] }));
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  fireEvent.click(await screen.findByRole("checkbox", { name: "writer" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "approver" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "other" }));
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ role_ids: [id(2), id(4)] });
});

it("drops the ticks of the last job when another one is chosen", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer, approver] }));
  plans.set("JUNIOR", plan("JUNIOR", { add: [junior] }));
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  fireEvent.click(await screen.findByRole("checkbox", { name: "approver" }));
  choose("JUNIOR");
  // Nothing can be sent before the roles of the new job are known.
  expect(screen.getByRole("button", { name: "Add staff" })).toBeDisabled();
  await suggestions();
  expect(screen.getByRole("checkbox", { name: "junior" })).toBeChecked();
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ role_ids: [id(3)] });
});

it("says what to do when the address is not verified yet", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer] }));
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, () =>
      HttpResponse.json(
        { detail: "email_verification_required: verify your email address" },
        { status: 403 }
      )
    )
  );
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  save();
  expect(await screen.findByText(VERIFY_FIRST)).toHaveAttribute(
    "role",
    "alert"
  );
});

it.each([
  ["the switch is off", false, true],
  ["the reader is not a superuser", true, false],
])("asks for no suggestion when %s", async (_why, on, superuser) => {
  actor.is_superuser = superuser;
  show(addStaff(), on);
  choose("SENIOR");
  expect(
    await screen.findByRole("checkbox", { name: "writer" })
  ).not.toBeChecked();
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ role_ids: [] });
  expect(planReads).toEqual([]);
});

const held = (n: number, name: string) => ({
  ...role(n, name),
  assignment_id: id(n + 50),
});
const change = plan("SENIOR", {
  add: [writer, { ...approver, covered_by: ["approver"] }],
  remove: [held(3, "junior")],
  review: [held(4, "other")],
});
const person = (saved: boolean) => (
  <JobRolesPerson
    gradeId="SENIOR"
    name="Test Staff"
    open
    saved={saved}
    userId={PERSON}
  />
);

it("previews a job that is not saved, with nothing to press", async () => {
  plans.set("SENIOR", change);
  show(person(false));
  expect(await screen.findByText(PREVIEW)).toBeInTheDocument();
  expect(screen.getByText("writer")).toBeInTheDocument();
  expect(
    screen.getByRole("group", { name: "Would be suggested to take away" })
  ).toHaveTextContent("junior");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it("confirms exactly what is ticked and leaves hand-given roles alone", async () => {
  plans.set("SENIOR", change);
  show(person(true));
  expect(await screen.findByText(COVERED)).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "other" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Give 1 role and take away 1 role" })
  );
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    path: `/api/v1/hr/setup/staff/${PERSON}/job-roles`,
    body: {
      grade_id: "SENIOR",
      add_role_ids: [id(1)],
      remove_assignment_ids: [id(53)],
    },
  });
});

it("changes the jobs a list includes and keeps the rest of it", async () => {
  const job = (grade: string, extra: object = {}) => ({
    grade_id: grade,
    grade_label: grade,
    department_id: "met",
    includes_grade_ids: [],
    roles: [],
    membership_roles: [],
    included_roles: [],
    included_membership_roles: [],
    ...extra,
  });
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/job-roles`, () =>
      HttpResponse.json({
        jobs: [job("SENIOR", { roles: [writer] }), job("JUNIOR")],
        choices: [writer, approver],
        membership_choices: [],
        starter_department_ids: [],
      })
    ),
    http.put(
      `${BASE}/api/v1/hr/setup/job-roles/:grade`,
      async ({ request }) => {
        await keep(request);
        return HttpResponse.json({ message: "Saved." });
      }
    )
  );
  show(<JobRolesSetup organisationId="gaa" />);
  const senior = (await screen.findByText("SENIOR")).closest("details");
  if (!senior) throw new Error("The job is not on the page");
  senior.open = true;
  fireEvent(senior, new Event("toggle"));
  fireEvent.click(await screen.findByRole("checkbox", { name: "JUNIOR" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "approver" }));
  fireEvent.click(screen.getByRole("button", { name: "Save list" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    path: "/api/v1/hr/setup/job-roles/SENIOR",
    body: {
      includes_grade_ids: ["JUNIOR"],
      membership_role_keys: [],
      roles: [
        { role_id: id(1), ask_first: false },
        { role_id: id(2), ask_first: true },
      ],
    },
  });
});
