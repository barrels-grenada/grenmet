import {
  authGetUsersQueryKey,
  configureApiClient,
} from "@barrelsgd/api-client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({ is_superuser: true }),
}));
vi.mock("./account-activation", () => ({
  AccountActivation: () => <p>Activation controls</p>,
}));
vi.mock("./cms-access-control", () => ({
  CmsAccessControl: () => <p>CMS controls</p>,
}));

import { CreateAccountDialog } from "./create-account-dialog";

const ACCOUNT = {
  id: "staff-id",
  first_name: "New",
  last_name: "Staff",
  email: "new@example.com",
  username: "newstaff",
  full_name: "New Staff",
  is_active: true,
  is_superuser: false,
  created_at: "2026-10-07T00:00:00Z",
  updated_at: "2026-10-07T00:00:00Z",
};
let submitted: unknown;
const server = setupServer(
  http.post(
    "http://localhost/api/v1/auth/onboarding/accounts",
    async ({ request }) => {
      submitted = await request.json();
      return HttpResponse.json(ACCOUNT, { status: 201 });
    }
  )
);
beforeAll(() => {
  configureApiClient({ baseURL: "http://localhost" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());
it("creates a work identity without an administrator choosing a password, then offers access and activation", async () => {
  const onCreated = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateAccountDialog onCreated={onCreated} />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  for (const [label, value] of [
    ["First name", "New"],
    ["Last name", "Staff"],
    ["Username", "newstaff"],
    ["Work email address", "new@example.com"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByText("Activation controls")).toBeInTheDocument();
  expect(screen.getByText("CMS controls")).toBeInTheDocument();
  expect(onCreated).toHaveBeenCalledOnce();
  expect(submitted).toEqual({
    first_name: "New",
    last_name: "Staff",
    username: "newstaff",
    email: "new@example.com",
  });
});

/** A list of accounts on the screen that is read once and never answers again. */
function SlowList({ reads }: { reads: { count: number } }) {
  useQuery({
    queryFn: () => {
      reads.count += 1;
      return reads.count === 1
        ? { count: 0, data: [] }
        : new Promise<never>(() => undefined);
    },
    queryKey: authGetUsersQueryKey({}),
  });
  return null;
}

it("shows the new account before the list is read again, so that it is not created twice", async () => {
  const reads = { count: 0 };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SlowList reads={reads} />
      <CreateAccountDialog />
    </QueryClientProvider>
  );
  await waitFor(() => expect(reads.count).toBe(1));
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  for (const [label, value] of [
    ["First name", "New"],
    ["Last name", "Staff"],
    ["Username", "newstaff"],
    ["Work email address", "new@example.com"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  await waitFor(() => expect(reads.count).toBe(2));
  expect(await screen.findByText("Activation controls")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
});

it("an answer that comes while the dialog is closed does not fill the next opening", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  server.use(
    http.post("http://localhost/api/v1/auth/onboarding/accounts", async () => {
      await held;
      return HttpResponse.json(ACCOUNT, { status: 201 });
    })
  );
  const onCreated = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateAccountDialog onCreated={onCreated} />
    </QueryClientProvider>
  );
  const open = screen.getByRole("button", {
    name: "New account without email",
  });
  fireEvent.click(open);
  for (const [label, value] of [
    ["First name", "New"],
    ["Last name", "Staff"],
    ["Username", "newstaff"],
    ["Work email address", "new@example.com"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() =>
    expect(
      screen.queryByRole("heading", { name: "Create a work account" })
    ).toBeNull()
  );
  answer();
  await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());

  fireEvent.click(open);
  expect(await screen.findByLabelText("First name")).toHaveValue("");
  expect(screen.queryByText("Activation controls")).toBeNull();
});

it("keeps the typed values when the account is refused", async () => {
  server.use(
    http.post("http://localhost/api/v1/auth/onboarding/accounts", () =>
      HttpResponse.json({ detail: "Email already in use" }, { status: 409 })
    )
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateAccountDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  for (const [label, value] of [
    ["First name", "New"],
    ["Last name", "Staff"],
    ["Username", "newstaff"],
    ["Work email address", "new@example.com"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Unable to create the account"
  );
  expect(screen.getByLabelText("First name")).toHaveValue("New");
  expect(screen.getByLabelText("Last name")).toHaveValue("Staff");
  expect(screen.getByLabelText("Username")).toHaveValue("newstaff");
  expect(screen.getByLabelText("Work email address")).toHaveValue(
    "new@example.com"
  );
});
