import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ShiftSwapSubmissions } from "./shift-swap-submissions";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => ({ id: "me" }) }));

const BASE = "http://localhost";
const HR = `${BASE}/api/v1/hr`;
const HEADING = "My shift exchange requests";
const DELETE_FAILED = /^Delete failed: /u;

function swap(overrides: Record<string, unknown>) {
  return {
    id: "s1",
    status: "DRAFT",
    requesting_user_id: "me",
    counterpart_user_id: "them",
    source_date: "2026-03-01",
    source_shift_code: "AM",
    target_date: "2026-03-02",
    target_shift_code: "PM",
    submitted_at: null,
    returned_reason: null,
    ...overrides,
  };
}

const server = setupServer();
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  server.resetHandlers();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});
afterAll(() => server.close());

function show(swaps: unknown[]) {
  server.use(
    http.get(`${HR}/shift-swaps/me`, () =>
      HttpResponse.json({ data: swaps, count: swaps.length })
    ),
    http.get(`${HR}/profile/me`, () =>
      HttpResponse.json({ employment: { department: { id: "d1" } } })
    ),
    http.get(`${HR}/departments/d1/members`, () =>
      HttpResponse.json({
        data: [{ user_id: "them", full_name: "Sample Colleague" }],
      })
    )
  );
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <ShiftSwapSubmissions />
    </QueryClientProvider>
  );
  return { ...view, client };
}

describe("ShiftSwapSubmissions", () => {
  it("renders nothing when there are no requests", async () => {
    const { container, client } = show([]);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(container.innerHTML).toBe("");
  });

  it("names the counterpart and hides an unknown one behind a neutral label", async () => {
    show([swap({}), swap({ id: "s2", counterpart_user_id: "gone" })]);
    expect(await screen.findByText("Sample Colleague")).toBeTruthy();
    expect(screen.getByText("Unknown staff member")).toBeTruthy();
    expect(screen.queryByText("gone")).toBeNull();
  });

  it("offers Edit and Delete on the person's own draft", async () => {
    show([swap({})]);
    expect(await screen.findByText("Edit")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });

  it("lets a returned request be edited, shows why, and offers no delete", async () => {
    show([swap({ status: "RETURNED", returned_reason: "Wrong date" })]);
    expect(await screen.findByText("Wrong date")).toBeTruthy();
    expect(screen.getByText("Edit")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it.each([
    ["someone else's draft", { requesting_user_id: "them" }],
    ["a submitted request", { status: "SUBMITTED" }],
    ["an approved request", { status: "APPROVED" }],
  ])("offers no actions on %s", async (_name, overrides) => {
    show([swap(overrides)]);
    expect(await screen.findByText(HEADING)).toBeTruthy();
    expect(screen.queryByText("Edit")).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it("deletes the chosen draft", async () => {
    let deleted = "";
    server.use(
      http.delete(`${HR}/shift-swaps/:id`, ({ params }) => {
        deleted = String(params.id);
        return new HttpResponse(null, { status: 204 });
      })
    );
    show([swap({})]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Draft deleted")
    );
    expect(deleted).toBe("s1");
  });

  it("says the delete failed and keeps the draft", async () => {
    server.use(
      http.delete(`${HR}/shift-swaps/:id`, () =>
        HttpResponse.json({ detail: "Already submitted" }, { status: 409 })
      )
    );
    show([swap({})]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(DELETE_FAILED)
      )
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });
});
