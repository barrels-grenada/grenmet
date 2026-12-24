import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

vi.mock("@/lib/page-account-client", async () => {
  const { createClient } = await import("@barrelsgd/api-client");
  return {
    useAccountClient: () =>
      createClient({
        baseURL: "http://localhost",
        headers: { "x-page-account": "page-user" },
      }),
  };
});

import { WarningForm } from "./warning-form";

const RE_1 = /four-letter ICAO/u;
const RE_2 = /not allowed/u;

const BASE = "http://localhost";
let body: unknown = null;
const server = setupServer();
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderForm(onCreated = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <WarningForm
        now={() => new Date("2026-12-10T14:30:00Z")}
        onCancel={vi.fn()}
        onCreated={onCreated}
        organisationId="org1"
      />
    </QueryClientProvider>
  );
  return onCreated;
}

describe("WarningForm", () => {
  it("shows errors beside fields and sends nothing when invalid", async () => {
    server.use(
      http.post("http://localhost/api/v1/aviationmet/org/warnings", () => {
        throw new Error("must not be called");
      })
    );
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText(RE_1)).toBeTruthy();
  });

  it("posts a valid draft with the organisation header", async () => {
    let org: string | null = null;
    server.use(
      http.post(
        "http://localhost/api/v1/aviationmet/org/warnings",
        async ({ request }) => {
          body = await request.json();
          org = request.headers.get("x-barrels-organisation");
          return HttpResponse.json({ id: "w9" }, { status: 201 });
        }
      )
    );
    const onCreated = renderForm();
    fireEvent.change(screen.getByLabelText("Aerodrome (ICAO)"), {
      target: { value: "tgpy" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("w9"));
    expect(org).toBe("org1");
    expect(body).toMatchObject({
      aerodrome: "TGPY",
      kind: "aerodrome",
    });
  });

  it("shows a server refusal in words", async () => {
    server.use(
      http.post("http://localhost/api/v1/aviationmet/org/warnings", () =>
        HttpResponse.json({ detail: "no" }, { status: 403 })
      )
    );
    renderForm();
    fireEvent.change(screen.getByLabelText("Aerodrome (ICAO)"), {
      target: { value: "TGPY" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText(RE_2)).toBeTruthy();
  });
});
