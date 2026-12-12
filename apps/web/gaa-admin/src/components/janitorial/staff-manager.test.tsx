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

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { catalogue, grants, staffList } from "@/lib/janitorial/test-fixtures";
import { groupGrants, StaffManager } from "./staff-manager";

const LOCK_NOTE = "Photos already exist";
const BASE = "http://localhost";
let received: unknown;
let revoked: string | undefined;
let linked: unknown;
const server = setupServer(
  http.post(`${BASE}/api/v1/janitorial/staff`, async ({ request }) => {
    received = await request.json();
    return HttpResponse.json(staffList.staff[0], { status: 201 });
  }),
  http.patch(`${BASE}/api/v1/janitorial/contractors/:id`, () =>
    HttpResponse.json({ ...staffList.contractors[0], revision: 2 })
  ),
  http.put(
    `${BASE}/api/v1/janitorial/contractors/:id/organisation`,
    async ({ request }) => {
      linked = await request.json();
      return HttpResponse.json({ ...staffList.contractors[0], revision: 3 });
    }
  ),
  http.post(`${BASE}/api/v1/janitorial/grants/:id/revoke`, ({ params }) => {
    revoked = String(params.id);
    return new HttpResponse(null, { status: 204 });
  })
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterAll(() => server.close());
afterEach(() => {
  received = undefined;
  revoked = undefined;
  linked = undefined;
});

function renderManager(contractors = staffList.contractors) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffManager
        buildings={catalogue.buildings}
        canManageScope
        canManageStaff
        contractors={contractors}
        grants={grants}
        staff={staffList.staff}
      />
    </QueryClientProvider>
  );
}

describe("groupGrants", () => {
  it("groups grants per person", () => {
    const [holder] = groupGrants([
      ...grants,
      { ...grants[0], id: "g2", buildingId: 1 } as (typeof grants)[number],
    ]);
    expect(holder?.name).toBe("Sam Supervisor");
    expect(holder?.grants.map((grant) => grant.buildingId)).toEqual([3, 1]);
  });
});

describe("StaffManager", () => {
  it("adds a staff member by Barrels Login email", async () => {
    renderManager();

    fireEvent.click(screen.getByRole("button", { name: "Add staff member" }));
    fireEvent.change(screen.getByLabelText("Barrels Login email"), {
      target: { value: "new@cleanco.example.com" },
    });
    fireEvent.change(screen.getByLabelText("Badge no."), {
      target: { value: "C-020" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(received).toEqual({
        email: "new@cleanco.example.com",
        contractorId: staffList.contractors[0]?.id,
        role: "cleaner",
        badgeNo: "C-020",
      })
    );
  });

  it("shows which organisation each contractor is linked to", () => {
    const [first] = staffList.contractors;
    renderManager([
      { ...first, organisationSlug: "cleanco" },
      { ...first, id: "c2", name: "Other Ltd", organisationSlug: null },
    ] as typeof staffList.contractors);
    expect(screen.getByText("Organisation: cleanco")).toBeInTheDocument();
    expect(
      screen.getByText("No organisation linked (photos need one)")
    ).toBeInTheDocument();
  });

  it("links a contractor to its organisation with the revision just saved", async () => {
    renderManager();

    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));
    fireEvent.change(screen.getByLabelText("Organisation (slug)"), {
      target: { value: "cleanco" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contractor" }));

    await waitFor(() =>
      expect(linked).toEqual({
        organisationSlug: "cleanco",
        expectedRevision: 2,
      })
    );
  });

  it("lets a scope manager change the organisation until photos exist", () => {
    const linked = {
      ...staffList.contractors[0],
      organisationId: "org_1",
      organisationSlug: "cleanco",
      organisationLocked: false,
    } as (typeof staffList.contractors)[number];
    renderManager([linked]);

    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));

    const field = screen.getByLabelText("Organisation (slug)");
    expect((field as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(LOCK_NOTE, { exact: false })).toBeNull();
  });

  it("locks the organisation and says why once photos exist", () => {
    const locked = {
      ...staffList.contractors[0],
      organisationId: "org_1",
      organisationSlug: "cleanco",
      organisationLocked: true,
    } as (typeof staffList.contractors)[number];
    renderManager([locked]);

    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));

    const field = screen.getByLabelText("Organisation (slug)");
    expect((field as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(LOCK_NOTE, { exact: false })).toBeTruthy();
  });

  it("revokes a building grant", async () => {
    renderManager();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Control Tower from Sam Supervisor",
      })
    );

    await waitFor(() => expect(revoked).toBe(grants[0]?.id));
    expect(router.refresh).toHaveBeenCalled();
  });
});
