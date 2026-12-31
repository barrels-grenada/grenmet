import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { BasicPayForm } from "./basic-pay-form";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const BASE = "http://localhost";
let answer: () => void = vi.fn();
const asked = vi.fn();
const server = setupServer(
  http.post(`${BASE}/api/v1/hr/payroll/basic-pay`, async () => {
    asked();
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    return HttpResponse.json({}, { status: 201 });
  })
);
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterAll(() => server.close());

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it("keeps what is typed for the next person while the first is saved", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BasicPayForm
        employees={[{ name: "Pat Example", user_id: "u1" }]}
        organisationId="gaa"
        securityUrl="https://auth.example/security"
      />
    </QueryClientProvider>
  );
  type("Employee", "u1");
  type("Monthly basic pay (XCD)", "2500");
  type("Standard hours per month", "160");
  type("Starts on", "2027-01-01");
  type("Reason for the change (optional)", "New contract");
  fireEvent.click(screen.getByRole("button", { name: "Save basic pay" }));
  await waitFor(() => expect(asked).toHaveBeenCalled());
  type("Monthly basic pay (XCD)", "3100");
  answer();
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(screen.getByLabelText("Monthly basic pay (XCD)")).toHaveProperty(
    "value",
    "3100"
  );
  expect(
    screen.getByLabelText("Reason for the change (optional)")
  ).toHaveProperty("value", "");
});
