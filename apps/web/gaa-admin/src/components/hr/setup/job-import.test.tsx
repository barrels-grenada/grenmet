import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { JobImport } from "./job-import";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

const URL_ = "http://localhost/api/v1/hr/setup/job-import";
const QUESTION = /Is this the same job as Fireman \(FIRE\)\?/u;
const CHIEF = /CHIEF/u;
const ALL_HERE = /has all the jobs/u;
const ONLY_HERE = /Only here, not in the structure/u;
const typed = { code: "FIRE", label: "Fireman", is_active: true };
const job = (code: string, maybe_same: object[] = []) => ({
  code,
  label: `The ${code}`,
  maybe_same,
});
const answer = (missing: object[]) => ({
  source_date: "2026-05-06",
  missing_departments: [],
  departments: [
    {
      department_id: "cfr",
      name: "Fire",
      missing,
      present: 0,
      switched_off: [],
      not_in_structure: [typed],
    },
  ],
});
const sent: unknown[] = [];
let missing: object[] = [];
const server = setupServer(
  http.get(URL_, () => HttpResponse.json(answer(missing)))
);
beforeAll(() => {
  configureApiClient({ baseURL: "http://localhost" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  sent.length = 0;
  vi.clearAllMocks();
});
afterAll(() => server.close());

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <JobImport organisationId="gaa" />
    </QueryClientProvider>
  );
async function open(summary: string) {
  const row = (await screen.findByText(summary)).closest("details");
  if (!row) throw new Error("The department is not on the page");
  row.open = true;
}

it("adds what is ticked and asks about a job that may be here already", async () => {
  missing = [job("CHIEF"), job("OFFICER", [typed])];
  server.use(
    http.post(URL_, async ({ request }) => {
      sent.push(await request.json());
      missing = [];
      return HttpResponse.json({ message: "1 job added." });
    })
  );
  show();
  await open("Fire");
  expect(screen.getByRole("checkbox", { name: CHIEF })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: QUESTION })).not.toBeChecked();
  expect(screen.getByText(ONLY_HERE)).toHaveTextContent("Fireman (FIRE)");
  fireEvent.click(screen.getByRole("button", { name: "Add 1 job" }));
  await waitFor(() =>
    expect(sent).toEqual([{ department_id: "cfr", codes: ["CHIEF"] }])
  );
  expect(await screen.findByText(ALL_HERE)).toBeInTheDocument();
  expect(toast.success).toHaveBeenCalledWith("Fire: 1 job added.");
});

it("reads again when somebody typed the job meanwhile", async () => {
  missing = [job("CHIEF")];
  server.use(
    http.post(URL_, () => {
      missing = [];
      return HttpResponse.json({ detail: "Reload." }, { status: 409 });
    })
  );
  show();
  await open("Fire");
  fireEvent.click(screen.getByRole("button", { name: "Add 1 job" }));
  expect(await screen.findByText(ALL_HERE)).toBeInTheDocument();
  expect(toast.error).toHaveBeenCalledWith("Fire: Reload.");
});
