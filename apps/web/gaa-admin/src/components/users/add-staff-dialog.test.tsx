import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { AddStaffDialog } from "./add-staff-dialog";
import {
  STEP_UP_AGAIN_MESSAGE,
  STEP_UP_CANCELLED_MESSAGE,
} from "./superuser-action-error";

vi.mock("sonner", () => ({ toast: { info: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const BASE = "http://localhost";
const added: unknown[] = [];
const server = setupServer(
  http.get(`${BASE}/api/v1/hr/organisations`, () =>
    HttpResponse.json([{ id: "gaa", code: "gaa", name: "GAA" }])
  ),
  http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
    HttpResponse.json([
      {
        id: "GRADE_ONE",
        department_id: "airport_ops",
        code: "ONE",
        label: "Officer",
        rank: 1,
        is_active: true,
      },
    ])
  ),
  http.get(`${BASE}/api/v1/auth/roles`, () =>
    HttpResponse.json({ data: [], count: 0 })
  ),
  http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
    added.push(await request.json());
    return HttpResponse.json({
      user_id: "00000000-0000-4000-8000-000000000002",
      email: "new@example.com",
      account_created: true,
      approved: true,
      department_id: "airport_ops",
      grade_id: "GRADE_ONE",
      roles_granted: [],
      roles_already_held: [],
      email_sent: true,
      message: "Account created, placed in Airport ops, approved.",
    });
  })
);
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

it("adds a person in one form and names what was done", async () => {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  fireEvent.change(await screen.findByLabelText("Email address"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(await screen.findByLabelText("Department and grade"), {
    target: { value: "GRADE_ONE" },
  });
  const buttons = screen.getAllByRole("button", { name: "Add staff" });
  fireEvent.click(buttons.at(-1) as HTMLElement);
  await waitFor(() => expect(added).toHaveLength(1));
  expect(added[0]).toMatchObject({
    email: "new@example.com",
    organisation_id: "gaa",
    department_id: "airport_ops",
    grade_id: "GRADE_ONE",
    role_ids: [],
  });
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Account created, placed in Airport ops, approved."
  );
});

const ROLE_ID = "00000000-0000-4000-8000-0000000000a2";

/** Serve one extra role and refuse the first `refusals` saves; returns what was sent. */
function serveRoleNeedingCode(refusals: number) {
  const sent: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, () =>
      HttpResponse.json({ data: [{ id: ROLE_ID, name: "reader" }], count: 1 })
    ),
    http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
      sent.push(await request.json());
      return sent.length <= refusals
        ? HttpResponse.json(
            { detail: "Step-up required", code: "step_up_required" },
            { status: 403 }
          )
        : HttpResponse.json({
            user_id: "00000000-0000-4000-8000-000000000002",
            email: "new@example.com",
            account_created: true,
            approved: true,
            department_id: "airport_ops",
            grade_id: "GRADE_ONE",
            roles_granted: ["reader"],
            roles_already_held: [],
            email_sent: true,
            message: "Account created, granted reader.",
          });
    }),
    http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
      HttpResponse.json({ step_up_verified_at: "2026-12-21T10:00:00Z" })
    )
  );
  return sent;
}

/** Hold the code check open; returns when it started and how to answer it. */
function holdCodeCheck() {
  const started = vi.fn();
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const answered = vi.fn();
  server.use(
    http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, async () => {
      started();
      await held;
      answered();
      return HttpResponse.json({ step_up_verified_at: "2026-12-22T10:00:00Z" });
    })
  );
  return { started, answered, answer: () => answer() };
}

/** Fill the whole form, tick the role and press Add staff; the prompt opens. */
async function addPersonWithRole() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  fireEvent.change(await screen.findByLabelText("Email address"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(await screen.findByLabelText("Department and grade"), {
    target: { value: "GRADE_ONE" },
  });
  fireEvent.click(await screen.findByLabelText("reader"));
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  return screen.findByLabelText("Authenticator code");
}

it("asks for the code when roles are given, then adds the person once", async () => {
  const sent = serveRoleNeedingCode(1);
  fireEvent.change(await addPersonWithRole(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(
    await screen.findByText("Done. Account created, granted reader.")
  ).toBeTruthy();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[1]).toMatchObject({ role_ids: [ROLE_ID] });
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
});

it("keeps what was typed, and sends nothing more, when the code is cancelled", async () => {
  const sent = serveRoleNeedingCode(1);
  await addPersonWithRole();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  expect(toast.info).toHaveBeenCalledWith(STEP_UP_CANCELLED_MESSAGE);
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(screen.getByLabelText("Email address")).toHaveValue("new@example.com");
  expect(screen.getByLabelText("Department and grade")).toHaveValue(
    "GRADE_ONE"
  );
  expect(screen.getByLabelText("reader")).toBeChecked();
  expect(sent).toHaveLength(1);
});

it("sends an empty role list when no role is ticked, which needs no code", async () => {
  const sent = serveRoleNeedingCode(0);
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  fireEvent.change(await screen.findByLabelText("Email address"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(await screen.findByLabelText("Department and grade"), {
    target: { value: "GRADE_ONE" },
  });
  // Ticked and unticked again: that is no role, not a role to confirm.
  fireEvent.click(await screen.findByLabelText("reader"));
  fireEvent.click(screen.getByLabelText("reader"));
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ role_ids: [] });
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
});

it("says so, and stops, when Add staff is refused again after the code", async () => {
  const sent = serveRoleNeedingCode(2);
  fireEvent.change(await addPersonWithRole(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(await screen.findByText(STEP_UP_AGAIN_MESSAGE)).toBeTruthy();
  expect(sent).toHaveLength(2);
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
});

it("adds nobody when the dialog is closed while the code is being checked", async () => {
  const sent = serveRoleNeedingCode(1);
  const check = holdCodeCheck();
  fireEvent.change(await addPersonWithRole(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  await waitFor(() => expect(check.started).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  check.answer();
  await waitFor(() => expect(check.answered).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sent).toHaveLength(1);
});

/** Keep a closing dialog on the page, as its closing animation does in a browser. */
function holdClosingAnimation() {
  const page = Element.prototype as { getAnimations?: unknown };
  const before = page.getAnimations;
  page.getAnimations = () => [{ finished: new Promise(() => undefined) }];
  return () => {
    if (before === undefined) Reflect.deleteProperty(page, "getAnimations");
    else page.getAnimations = before;
  };
}

it("adds nobody while the dialog is still closing", async () => {
  const sent = serveRoleNeedingCode(1);
  const check = holdCodeCheck();
  fireEvent.change(await addPersonWithRole(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  await waitFor(() => expect(check.started).toHaveBeenCalledOnce());
  const release = holdClosingAnimation();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    check.answer();
    await waitFor(() => expect(check.answered).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("Add staff", { selector: "h2" })).toBeTruthy();
    expect(sent).toHaveLength(1);
  } finally {
    release();
  }
});

it("locks the form while its code is asked for, and unlocks it on cancel", async () => {
  const sent = serveRoleNeedingCode(1);
  await addPersonWithRole();
  const fields = ["Email address", "Department and grade", "reader"];
  for (const name of fields) expect(screen.getByLabelText(name)).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  for (const name of fields) expect(screen.getByLabelText(name)).toBeEnabled();
  expect(sent).toHaveLength(1);
});

it("locks the form while the first request is still running", async () => {
  const sent = serveRoleNeedingCode(1);
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
      sent.push(await request.json());
      await held;
      return HttpResponse.json(
        { detail: "Step-up required", code: "step_up_required" },
        { status: 403 }
      );
    })
  );
  const prompt = addPersonWithRole();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(screen.getByLabelText("reader")).toBeDisabled();
  answer();
  await prompt;
  expect(screen.getByLabelText("reader")).toBeDisabled();
});

it("ends the change when another organisation is chosen", async () => {
  const sent = serveRoleNeedingCode(1);
  server.use(
    http.get(`${BASE}/api/v1/hr/organisations`, () =>
      HttpResponse.json([
        { id: "gaa", code: "gaa", name: "GAA" },
        { id: "other", code: "other", name: "Other" },
      ])
    )
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  // Both organisations' grades are loaded, so the form shows at once on a change.
  const organisation = await screen.findByLabelText("Organisation");
  fireEvent.change(organisation, { target: { value: "gaa" } });
  await screen.findByLabelText("Email address");
  fireEvent.change(organisation, { target: { value: "other" } });
  fireEvent.change(await screen.findByLabelText("Email address"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(screen.getByLabelText("Department and grade"), {
    target: { value: "GRADE_ONE" },
  });
  fireEvent.click(await screen.findByLabelText("reader"));
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  await screen.findByLabelText("Authenticator code");
  fireEvent.change(organisation, { target: { value: "gaa" } });
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(screen.getByLabelText("Email address")).toHaveValue("");
  expect(sent).toHaveLength(1);
});
