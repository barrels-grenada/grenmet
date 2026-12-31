import type { StaffRecord } from "@barrelsgd/api-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  approveStaffAction,
  endAccessAction,
} from "@/app/[orgSlug]/staff/[userId]/manage/actions";
import {
  ApproveForm,
  EndAccessForm,
  SupervisorForm,
} from "./staff-manage-forms";

vi.mock("@/app/[orgSlug]/staff/[userId]/manage/actions", () => ({
  approveStaffAction: vi.fn(),
  endAccessAction: vi.fn(),
  saveSupervisorAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/staff/waiting/actions", () => ({
  addWaitingAction: vi.fn(),
}));

const MEMBER = {
  email: "ada@example.com",
  email_verified: true,
  grade_id: "g-1",
  mailbox_ready: true,
  name: "Ada",
  registration_pending: true,
  supervisor_id: "boss",
  user_id: "u-1",
  version: "v7",
} as StaffRecord;
const GRADES = [{ id: "g-1", label: "Operations: One" }];
const answer = { message: "It is done.", status: "done" as const };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(approveStaffAction).mockResolvedValue(answer);
  vi.mocked(endAccessAction).mockResolvedValue(answer);
});

it("keeps the answer after somebody is approved", async () => {
  const form = { grades: GRADES, orgSlug: "gaa" };
  const { rerender } = render(<ApproveForm {...form} member={MEMBER} />);
  expect(screen.getByRole("combobox")).toHaveValue("g-1");
  expect(screen.getByText("ada@example.com")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button"));
  await screen.findByText("It is done.");
  expect(vi.mocked(approveStaffAction).mock.calls[0]?.[3].get("version")).toBe(
    "v7"
  );
  rerender(
    <ApproveForm
      {...form}
      member={{ ...MEMBER, registration_pending: false }}
    />
  );
  expect(screen.getByRole("status")).toHaveTextContent("It is done.");
  expect(screen.queryByRole("button")).toBeNull();
});

it("keeps the answer after access has ended", async () => {
  const form = { name: "Ada", orgSlug: "gaa", userId: "u-1" };
  const { rerender } = render(<EndAccessForm {...form} ended={false} />);
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  fireEvent.click(screen.getByRole("button"));
  await screen.findByText("It is done.");
  rerender(<EndAccessForm {...form} ended />);
  expect(screen.getByRole("status")).toHaveTextContent("It is done.");
  expect(screen.queryByRole("button")).toBeNull();
});

it("shows the supervisor and mailbox as they are stored", () => {
  render(
    <SupervisorForm
      choices={[{ id: "boss", name: "Boss" }]}
      member={MEMBER}
      orgSlug="gaa"
    />
  );
  expect(screen.getByRole("combobox")).toHaveValue("boss");
  expect(screen.getByRole("checkbox")).toBeChecked();
});
