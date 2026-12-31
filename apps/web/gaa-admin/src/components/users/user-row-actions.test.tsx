import type { UserPublic } from "@barrelsgd/api-client";
import { configureApiClient } from "@barrelsgd/api-client";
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
import {
  REACTIVATE_STEP_UP_MESSAGE,
  STEP_UP_CANCELLED_MESSAGE,
} from "./superuser-action-error";
import { UserRowActions } from "./user-row-actions";

vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({ is_superuser: true }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

const BASE = "http://localhost";
const OPEN_ACTIONS = /open actions/iu;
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

async function reactivate(row: UserPublic = INACTIVE) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <UserRowActions row={{ name: "Hol Der", user: row }} />
    </QueryClientProvider>
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: OPEN_ACTIONS }));
  fireEvent.click(await screen.findByText("Reactivate account"));
  return view;
}

describe("UserRowActions reactivation", () => {
  it.each([
    [
      "its prompt is closed",
      () => fireEvent.click(screen.getByRole("button", { name: "Close" })),
      STEP_UP_CANCELLED_MESSAGE,
    ],
    [
      "its row leaves the table",
      (leave: () => void) => leave(),
      "A change for holder was not made: it needs a fresh two-step check. Open the person again to make it.",
    ],
  ])("says once that nothing was changed when %s", async (_, end, words) => {
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-9`, () =>
        HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        )
      )
    );
    const { unmount } = await reactivate();
    await screen.findByLabelText("Authenticator code");
    end(unmount);
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledExactlyOnceWith(words)
    );
  });

  it("asks for the authenticator code on step_up_required and retries once", async () => {
    let patches = 0;
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-9`, () => {
        patches += 1;
        return patches === 1
          ? HttpResponse.json(
              { detail: "Step-up required", code: "step_up_required" },
              { status: 403 }
            )
          : HttpResponse.json({ ...INACTIVE, is_active: true });
      }),
      http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-17T10:00:00Z" })
      ),
      http.get(`${BASE}/api/v1/auth/users`, () =>
        HttpResponse.json({ data: [], count: 0 })
      )
    );
    await reactivate();
    const code = await screen.findByLabelText("Authenticator code");
    await waitFor(() => expect(code).toHaveFocus());
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("holder reactivated")
    );
    expect(patches).toBe(2);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: OPEN_ACTIONS })).toHaveFocus()
    );
  });

  it("names the closing it was read with, so that no other one ends", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-9`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ...INACTIVE, is_active: true });
      })
    );
    await reactivate({ ...INACTIVE, closure_id: "c-1" });
    await waitFor(() =>
      expect(bodies).toEqual([{ is_active: true, restore_closure_id: "c-1" }])
    );
  });

  it("explains a console-only refusal that a good code does not lift", async () => {
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-9`, () =>
        HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        )
      ),
      http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-17T10:00:00Z" })
      )
    );
    await reactivate();
    fireEvent.change(await screen.findByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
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
        "It is not known whether holder was reactivated: something went wrong. Check the account before you try again."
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

  it("offers no way back for an account that was deleted for good", async () => {
    const deleted = {
      ...INACTIVE,
      email: "deleted-0f3a@example.com",
      username: "deleted-0f3a",
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UserRowActions row={{ name: "Deleted user", user: deleted }} />
      </QueryClientProvider>
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: OPEN_ACTIONS }));
    expect(await screen.findByText("Manage roles & access")).toBeVisible();
    expect(screen.queryByText("Reactivate account")).toBeNull();
  });

  it("opens Manage for an account that its owner closed, and restores nothing yet", async () => {
    const onManage = vi.fn();
    const closed = { ...INACTIVE, closed_until: "2027-01-30T01:00:00Z" };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UserRowActions
          onManage={onManage}
          row={{ name: "Hol Der", user: closed }}
        />
      </QueryClientProvider>
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: OPEN_ACTIONS }));
    fireEvent.click(await screen.findByText("Restore closed account…"));
    expect(onManage).toHaveBeenCalledExactlyOnceWith(closed);
    expect(screen.queryByText("Reactivate account")).toBeNull();
  });
});
