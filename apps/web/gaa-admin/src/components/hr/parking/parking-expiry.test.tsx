import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { ParkingExpiry } from "./parking-expiry";

const server = setupServer();
beforeAll(() => {
  configureApiClient({ baseURL: "http://localhost" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
function show() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ParkingExpiry />
    </QueryClientProvider>
  );
}
it("shows insurance warnings, does not treat an unissued decal as valid, and paginates", async () => {
  const pages: string[] = [];
  server.use(
    http.get("http://localhost/api/v1/hr/parking-permits", ({ request }) => {
      const url = new URL(request.url);
      const page = url.searchParams.get("page") ?? "1";
      pages.push(page);
      expect(url.searchParams.has("department_id")).toBe(false);
      return HttpResponse.json({
        count: 21,
        data: [
          {
            id: page,
            vehicle_registration_no: page === "1" ? "P100" : "P200",
            status: "SUBMITTED",
            vehicle_insurance_expiry_date: "2020-01-01",
            valid_to: "2099-01-01",
            issued_at: null,
          },
        ],
      });
    })
  );
  show();
  expect(await screen.findByText("P100")).toBeVisible();
  expect(screen.getByText("Expired", { selector: "span" })).toBeVisible();
  expect(screen.getByText("Decal not issued")).toBeVisible();
  expect(screen.queryByText("Current")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Expiry filter (current page)"), {
    target: { value: "current" },
  });
  expect(
    screen.getByText("No parking permits match on this page.")
  ).toBeVisible();
  fireEvent.change(screen.getByLabelText("Expiry filter (current page)"), {
    target: { value: "all" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Next applications" }));
  expect(await screen.findByText("P200")).toBeVisible();
  expect(pages).toEqual(["1", "2"]);
});
it("shows nothing without an application: the list above says that there is none", async () => {
  const asked = vi.fn();
  server.use(
    http.get("http://localhost/api/v1/hr/parking-permits", () => {
      asked();
      return HttpResponse.json({ count: 0, data: [] });
    })
  );
  show();
  await waitFor(() => expect(asked).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Parking expiry" })).toBeNull()
  );
});
it("shows read failures with an access error", async () => {
  server.use(
    http.get("http://localhost/api/v1/hr/parking-permits", () =>
      HttpResponse.json({}, { status: 403 })
    )
  );
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Unable to load parking permits."
  );
});

it("keeps the error and its retry when a later read fails after an empty list", async () => {
  let fail = false;
  server.use(
    http.get("http://localhost/api/v1/hr/parking-permits", () =>
      fail
        ? new HttpResponse(null, { status: 500 })
        : HttpResponse.json({ count: 0, data: [] })
    )
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ParkingExpiry />
    </QueryClientProvider>
  );
  await waitFor(() =>
    expect(client.getQueryState(["parking-expiry", 1])?.status).toBe("success")
  );
  fail = true;
  await client.invalidateQueries({ queryKey: ["parking-expiry"] });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Unable to load parking permits."
  );
});
