import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadNoticeTargets } from "@/lib/hr-notices";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import NoticesPage from "./page";

const action = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-notices", () => ({ loadNoticeTargets: vi.fn() }));
vi.mock("./actions", () => ({ noticeAction: action }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const TARGETS = {
  departments: [{ id: "ops", name: "Operations", recipients: 1 }],
  roles: [{ key: "staff", name: "Staff", recipients: 30 }],
};

async function show() {
  render(await NoticesPage({ params: Promise.resolve({ orgSlug: "gaa" }) }));
}

function fill() {
  fireEvent.change(screen.getByLabelText("Send to"), {
    target: { value: "department:ops" },
  });
  fireEvent.change(screen.getByLabelText("Subject"), {
    target: { value: "Fire drill" },
  });
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "Gate 2" },
  });
}

beforeEach(() => {
  action.mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadNoticeTargets).mockReset();
  vi.mocked(loadNoticeTargets).mockResolvedValue({
    ok: true,
    targets: TARGETS,
  });
});

describe("Send a notice (/<orgSlug>/notices)", () => {
  it("lists departments and roles with their counts", async () => {
    await show();
    expect(
      screen.getByRole("option", { name: "Operations (1 person)" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Staff (30 people)" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Subject")).toBeRequired();
    expect(screen.getByLabelText("Message")).toBeRequired();
  });

  it("draws no form for a person without the permission", async () => {
    vi.mocked(loadNoticeTargets).mockResolvedValue({
      ok: false,
      reason: "not-allowed",
    });
    await show();
    expect(
      screen.getByText("You do not have permission", { exact: false })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("never shows a failed read as an empty list", async () => {
    vi.mocked(loadNoticeTargets).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent("could not load");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says when there is nobody to send to", async () => {
    vi.mocked(loadNoticeTargets).mockResolvedValue({
      ok: true,
      targets: { departments: [], roles: [] },
    });
    await show();
    expect(
      screen.getByText("no departments or roles", { exact: false })
    ).toBeInTheDocument();
  });

  it("submits once on a double click and disables the button", async () => {
    let finish: (value: unknown) => void = () => undefined;
    action.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    await show();
    fill();
    const button = screen.getByRole("button", { name: "Review notice" });
    const click = () =>
      act(() => {
        fireEvent.click(button);
        return Promise.resolve();
      });
    await click();
    expect(button).toBeDisabled();
    await click();
    expect(action).toHaveBeenCalledTimes(1);

    await act(() => {
      finish({
        step: "confirm",
        draft: {
          target: "department:ops",
          title: "Fire drill",
          message: "Gate 2",
        },
        targetName: "Operations",
        recipients: 12,
      });
      return Promise.resolve();
    });
    expect(
      screen.getByRole("heading", { name: "Check before you send" })
    ).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "Send to 12 people" })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Back to editing" })
    ).toBeEnabled();
  });
});
