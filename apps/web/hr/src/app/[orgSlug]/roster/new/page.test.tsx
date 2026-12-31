import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadRosterDepartments, loadRosterPeriods } from "@/lib/hr-roster";
import NewRosterPage from "./page";

vi.mock("./actions", () => ({
  createRosterMonthAction: vi.fn(),
  importRosterAction: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-roster", () => ({
  loadRosterDepartments: vi.fn(),
  loadRosterPeriods: vi.fn(),
}));

const open = async (orgSlug = "gaa", department = "ops") =>
  render(
    await NewRosterPage({
      params: Promise.resolve({ orgSlug }),
      searchParams: Promise.resolve({ department }),
    })
  );

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [{ id: "org-1", name: "GAA", scope: "ALL", slug: "gaa" }],
  });
  vi.mocked(loadRosterDepartments).mockResolvedValue({
    ok: true,
    value: [{ id: "ops", name: "Operations" }],
  } as never);
  vi.mocked(loadRosterPeriods)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: { callerActions: ["edit"], periods: [] },
    } as never);
});

it("shows both ways to somebody who may change the roster", async () => {
  await open();
  expect(
    screen.getByRole("form", { name: "Start an empty roster" })
  ).toBeInTheDocument();
  expect(
    screen.getByRole("form", { name: "Import a roster file" })
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Import it" })).toBeNull();
});

it("shows no form to a viewer or for a foreign department", async () => {
  await open("gaa", "elsewhere");
  expect(loadRosterPeriods).not.toHaveBeenCalled();
  vi.mocked(loadRosterPeriods).mockResolvedValue({
    ok: true,
    value: { callerActions: [], periods: [] },
  } as never);
  await open();
  expect(screen.queryByRole("form")).toBeNull();
  expect(
    screen.getAllByText("You cannot make a roster for this department.")
  ).toHaveLength(2);
});

it("tells a failed read apart from no access", async () => {
  vi.mocked(loadRosterPeriods).mockResolvedValue({
    ok: false,
    reason: "unavailable",
  });
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("could not load");
});
