import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { CreateAccountDialog } from "./create-account-dialog";

vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({ is_superuser: true }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const AUTH = "http://localhost/api/v1/auth";
const server = setupServer(
  http.post(`${AUTH}/onboarding/accounts`, () =>
    HttpResponse.json(
      {
        id: "new-1",
        first_name: "New",
        last_name: "Staff",
        email: "new@example.com",
        username: "newstaff",
        full_name: "New Staff",
        is_active: true,
        is_superuser: false,
        created_at: "2026-10-07T00:00:00Z",
        updated_at: "2026-10-07T00:00:00Z",
      },
      { status: 201 }
    )
  ),
  http.get(`${AUTH}/onboarding/new-1`, () =>
    HttpResponse.json({
      user_id: "new-1",
      email_verified: false,
      password_setup_pending: true,
      activation_pending: false,
      can_issue_activation: true,
      apps: [],
    })
  ),
  http.post(`${AUTH}/onboarding/new-1/activation`, () =>
    HttpResponse.json(
      { detail: "Step-up required", code: "step_up_required" },
      { status: 403 }
    )
  )
);
beforeAll(() => {
  configureApiClient({ baseURL: "http://localhost" });
  server.listen({ onUnhandledRequest: "error" });
});
afterAll(() => server.close());

it("changes no CMS access while the activation link of the new account waits for its code", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateAccountDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  for (const label of [
    "First name",
    "Last name",
    "Username",
    "Work email address",
  ]) {
    fireEvent.change(screen.getByLabelText(label), {
      target: { value: label.startsWith("Work") ? "new@example.com" : "New" },
    });
  }
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  fireEvent.click(await screen.findByRole("checkbox"));
  const save = screen.getByRole("button", { name: "Save CMS access" });
  expect(save).toBeEnabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Create activation link" })
  );
  await screen.findByLabelText("Authenticator code");
  expect(save).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "CMS access" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  expect(save).toBeEnabled();
});
