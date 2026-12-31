import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadRosterDepartments } from "@/lib/hr-roster";
import {
  loadTerminalMembers,
  loadTerminalPunches,
  loadTerminalUsers,
} from "@/lib/hr-terminal";
import TerminalPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-roster", () => ({ loadRosterDepartments: vi.fn() }));
vi.mock("@/lib/hr-terminal", () => ({
  loadTerminalMembers: vi.fn(),
  loadTerminalPunches: vi.fn(),
  loadTerminalUsers: vi.fn(),
}));
vi.mock("./actions", () => ({
  importPunchesAction: vi.fn(),
  decideAgainAction: vi.fn(),
  linkDeviceAction: vi.fn(),
  removeLinkAction: vi.fn(),
}));

const GAA = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const DEPARTMENTS = {
  ok: true as const,
  value: [
    {
      id: "ops",
      name: "Operations",
      code: "gaa-ops",
      organisation_id: "org-1",
    },
  ],
};
const PUNCH = {
  id: "55555555-5555-4555-8555-555555555555",
  department_id: "ops",
  terminal: "Main gate",
  device_user_id: "77",
  punched_at: "2026-12-01T12:00:00Z",
  outcome: "UNMAPPED" as const,
  import_id: "66666666-6666-4666-8666-666666666666",
};
const NOT_LINKED = /Not linked/u;
const NO_MANAGE = /do not manage terminal punches/u;
const COULD_NOT_LOAD = /could not load the terminal punches/u;
const NEEDS_ATTENTION = /Nothing needs attention/u;

function props(searchParams: Record<string, string> = {}) {
  return {
    params: Promise.resolve({ orgSlug: "gaa" }),
    searchParams: Promise.resolve(searchParams),
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadRosterDepartments).mockResolvedValue(DEPARTMENTS);
  vi.mocked(loadTerminalPunches)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: { data: [PUNCH], count: 1 },
    });
  vi.mocked(loadTerminalUsers)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: { data: [], count: 0 },
    });
  vi.mocked(loadTerminalMembers).mockReset().mockResolvedValue({
    ok: true,
    value: [],
  });
});

describe("Terminal punches (/<orgSlug>/terminal)", () => {
  it("lists a held punch with its outcome and the Decide again form", async () => {
    render(await TerminalPage(props()));
    expect(screen.getByText(NOT_LINKED, { exact: false })).toBeInTheDocument();
    expect(screen.getByText("77")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Decide again" })
    ).toBeInTheDocument();
  });

  it("has a form to upload an export", async () => {
    render(await TerminalPage(props()));
    const upload = screen.getByRole("form", { name: "Upload an export" });
    expect(within(upload).getByLabelText("Export file")).toBeRequired();
    expect(
      within(upload).getByLabelText("Name of the terminal")
    ).toBeRequired();
  });

  it("passes only a valid outcome and offset to the API", async () => {
    render(await TerminalPage(props({ outcome: "BOGUS", offset: "-4" })));
    expect(loadTerminalPunches).toHaveBeenCalledWith(
      "tok-1",
      "ops",
      undefined,
      0
    );
  });

  it("falls back to an own department for a foreign department id", async () => {
    render(await TerminalPage(props({ department: "elsewhere" })));
    expect(loadTerminalPunches).toHaveBeenCalledWith(
      "tok-1",
      "ops",
      undefined,
      0
    );
  });

  it("says roster management is needed when departments are refused", async () => {
    vi.mocked(loadRosterDepartments).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await TerminalPage(props()));
    expect(screen.getByText(NO_MANAGE)).toBeInTheDocument();
    expect(loadTerminalPunches).not.toHaveBeenCalled();
  });

  it("shows an alert, not an empty list, when punches fail to load", async () => {
    vi.mocked(loadTerminalPunches).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await TerminalPage(props()));
    expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_LOAD);
    expect(screen.queryByText(NEEDS_ATTENTION)).not.toBeInTheDocument();
  });
});
