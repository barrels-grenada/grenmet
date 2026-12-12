import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { AddStaffDialog } from "./add-staff-dialog";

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
