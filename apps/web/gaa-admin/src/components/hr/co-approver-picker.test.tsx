import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { CoApproverPicker } from "./co-approver-picker";

const BASE = "http://localhost";
const MEMBERS_URL = `${BASE}/api/v1/hr/departments/:departmentId/members`;
const ANN = /^Ann Tamar/u;
const CAL = /^Cal Tamar/u;

const member = (userId: string, firstName: string) => ({
  user_id: userId,
  first_name: firstName,
  last_name: "Tamar",
  position: null,
});

const server = setupServer(
  http.get(MEMBERS_URL, () =>
    HttpResponse.json({
      data: [member("u1", "Ann"), member("u2", "Ben"), member("u3", "Cal")],
      count: 3,
    })
  )
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderPicker(props: {
  maxSelected?: number;
  onChange: (ids: string[]) => void;
  selected: string[];
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CoApproverPicker departmentId="dept_met" {...props} />
    </QueryClientProvider>
  );
}

describe("CoApproverPicker limit", () => {
  it("stops further choices once the limit is reached", async () => {
    const onChange = vi.fn();
    renderPicker({ maxSelected: 2, onChange, selected: ["u1", "u2"] });
    fireEvent.click(
      screen.getByRole("button", { name: "2 co-approvers selected" })
    );
    const third = await screen.findByRole("button", { name: CAL });
    expect(third).toBeDisabled();
    expect(
      screen.getByText("You can name up to 2 co-approvers.")
    ).toBeInTheDocument();
    fireEvent.click(third);
    expect(onChange).not.toHaveBeenCalled();

    // A chosen colleague can still be removed at the limit.
    fireEvent.click(screen.getByRole("button", { name: ANN }));
    expect(onChange).toHaveBeenCalledWith(["u2"]);
  });

  it("allows any number without a limit", async () => {
    const onChange = vi.fn();
    renderPicker({ onChange, selected: ["u1", "u2"] });
    fireEvent.click(
      screen.getByRole("button", { name: "2 co-approvers selected" })
    );
    const third = await screen.findByRole("button", { name: CAL });
    expect(third).toBeEnabled();
    fireEvent.click(third);
    expect(onChange).toHaveBeenCalledWith(["u1", "u2", "u3"]);
  });
});
