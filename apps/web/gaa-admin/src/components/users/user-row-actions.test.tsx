import {
  configureApiClient,
  type RolePublic,
  type UserPublic,
} from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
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
import { reportError } from "@/lib/report-error";
import { REACTIVATE_STEP_UP_MESSAGE } from "./superuser-action-error";
import { UserRowActions } from "./user-row-actions";

vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({ is_superuser: true }),
}));
vi.mock("./manage-user-dialog", () => ({ ManageUserDialog: () => null }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const BASE = "http://localhost";
const OPEN_ACTIONS = /open actions/iu;
const ROLES: RolePublic[] = [];
const INACTIVE: UserPublic = {
  id: "u-9",
  email: "holder@example.com",
  username: "holder",
  first_name: "Hol",
  last_name: "Der",
  full_name: "Hol Der",
  is_active: false,
  is_superuser: false,
  created_at: "2026-01-01T00:00:00+0000",
  updated_at: "2026-01-01T00:00:00+0000",
};

const server = setupServer();
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  vi.clearAllMocks();
});
afterAll(() => server.close());

async function reactivate() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <UserRowActions roles={ROLES} row={{ name: "Hol Der", user: INACTIVE }} />
    </QueryClientProvider>
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: OPEN_ACTIONS }));
  fireEvent.click(await screen.findByText("Reactivate account"));
}

describe("UserRowActions reactivation", () => {
  it("explains a step_up_required refusal instead of throwing", async () => {
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-9`, () =>
        HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        )
      )
    );
    await reactivate();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(REACTIVATE_STEP_UP_MESSAGE)
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure and still shows a message", async () => {
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-9`, () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 })
      )
    );
    await reactivate();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Something went wrong. Try again."
      )
    );
    expect(reportError).toHaveBeenCalled();
  });

  it("confirms a successful reactivation", async () => {
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-9`, () =>
        HttpResponse.json({ ...INACTIVE, is_active: true })
      ),
      http.get(`${BASE}/api/v1/auth/users`, () =>
        HttpResponse.json({ data: [], count: 0 })
      )
    );
    await reactivate();
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("holder reactivated")
    );
    expect(toast.error).not.toHaveBeenCalled();
  });
});
