import type { CarparkMemberAccess } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listParkingAccess: vi.fn() }));
vi.mock("@/lib/api", () => api);
vi.mock("@/app/(console)/organisations/parking-actions", () => {
  const action = () => Promise.resolve(undefined as never);
  return { addParkingMemberAction: action, setParkingAccessAction: action };
});

const { ParkingAccessSection } = await import("./parking-section");

const ann: CarparkMemberAccess = {
  access: "attendant",
  can_sign_in: true,
  email: "ann@example.gd",
  full_access: false,
  full_name: "Ann Lee",
  membership_id: "mem_1",
  role: "member",
};
const bo: CarparkMemberAccess = {
  ...ann,
  access: "none",
  can_sign_in: false,
  email: "bo@example.gd",
  full_access: true,
  full_name: "Bo Reid",
  membership_id: "mem_2",
  role: "owner",
};

async function show(
  rows: CarparkMemberAccess[],
  { count = rows.length, enabled = true, notice = "" } = {}
) {
  api.listParkingAccess.mockResolvedValue({ data: rows, count });
  render(
    await ParkingAccessSection({
      accessToken: "tok",
      apps: [{ app_key: "carpark", enabled }],
      noticeCode: notice,
      organisationId: "org_1",
    })
  );
}

function item(name: string): HTMLElement {
  const found = screen.getByText(name, { selector: "p" }).closest("li");
  if (!found) throw new Error(`${name} is not in the list`);
  return found;
}

describe("Parking access on the organisation page", () => {
  it("is absent while the organisation has no Parking", async () => {
    api.listParkingAccess.mockClear();
    await show([ann], { enabled: false });
    expect(screen.queryByText("Ann Lee")).toBeNull();
    expect(api.listParkingAccess).not.toHaveBeenCalled();
  });

  it("starts each form on what the person has now", async () => {
    await show([ann]);
    expect(item("Ann Lee")).toHaveTextContent("Attendant");
    expect(item("Ann Lee")).toHaveTextContent("Can sign in.");
    const access = within(item("Ann Lee")).getByRole("combobox", {
      hidden: true,
    });
    expect(access).toHaveValue("attendant");
    expect(
      within(access).getAllByRole("option", { hidden: true })
    ).toHaveLength(3);
  });

  it("offers an owner only the sign-in, and nothing once they have it", async () => {
    await show([bo, { ...bo, can_sign_in: true, full_name: "Cy Joseph" }]);
    expect(item("Bo Reid")).toHaveTextContent("Can do everything");
    expect(within(item("Bo Reid")).queryByRole("combobox")).toBeNull();
    expect(item("Bo Reid")).toHaveTextContent("Allow sign-in");
    expect(item("Cy Joseph").querySelector("form")).toBeNull();
  });

  it("adds a person as attendant or manager, with a reason", async () => {
    await show([]);
    expect(screen.getByText("No active members.")).toBeInTheDocument();
    const add = within(
      screen.getByRole("form", { name: "Add a person to Parking" })
    );
    expect(add.getByLabelText("Parking access")).toHaveValue("attendant");
    expect(add.queryByRole("option", { name: "No Parking access" })).toBeNull();
    expect(add.getByLabelText("Reason (10 to 500 characters)")).toBeRequired();
  });

  it("says how a change ended and when the list is cut", async () => {
    await show([ann], { count: 60, notice: "parking-off" });
    expect(screen.getByRole("alert")).toHaveTextContent("not turned on");
    expect(screen.getByText("Showing the first 1 members.")).toBeVisible();
  });
});
