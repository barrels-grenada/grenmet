import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { leaveFormBody } from "@/components/leave-form-body";
import { loadMyLeaveRequests } from "@/lib/hr-my-leave";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import ChangeLeavePage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-my-leave", () => ({ loadMyLeaveRequests: vi.fn() }));
vi.mock("@/components/leave-form-body", () => ({ leaveFormBody: vi.fn() }));

const CANNOT = /cannot be changed/u;
const REASON = /came back to you: Add a date/u;
const COULD_NOT = /could not load this request/u;

const open = async (requestId = "req-1") =>
  render(
    await ChangeLeavePage({
      params: Promise.resolve({ orgSlug: "gaa", requestId }),
    })
  );
const mine = (status: string) =>
  vi.mocked(loadMyLeaveRequests).mockResolvedValue({
    list: {
      data: [{ id: "req-1", returned_reason: "Add a date", status }],
    } as never,
    ok: true,
  });

beforeEach(() => {
  vi.mocked(leaveFormBody)
    .mockReset()
    .mockResolvedValue(<form />);
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [{ id: "org-1", name: "GAA", scope: "SELF", slug: "gaa" }],
  });
});

it("opens the person's returned request with the reason", async () => {
  mine("RETURNED");
  await open();
  expect(screen.getByText(REASON)).toBeInTheDocument();
  expect(leaveFormBody).toHaveBeenCalledWith(
    expect.objectContaining({
      request: expect.objectContaining({ id: "req-1" }),
    })
  );
});

it("shows no form for a request that was sent, is not theirs or did not load", async () => {
  mine("SUBMITTED");
  const sent = await open();
  expect(screen.getByText(CANNOT)).toBeInTheDocument();
  sent.unmount();
  mine("RETURNED");
  const other = await open("someone-elses");
  expect(screen.getByText(CANNOT)).toBeInTheDocument();
  other.unmount();
  vi.mocked(loadMyLeaveRequests).mockResolvedValue({
    ok: false,
    reason: "unavailable",
  });
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT);
  expect(leaveFormBody).not.toHaveBeenCalled();
});
