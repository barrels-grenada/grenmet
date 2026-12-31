import type { JobRole, JobRolesPlan } from "@barrelsgd/api-client";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  importJobsAction,
  saveJobRolesAction,
  startJobRolesAction,
} from "@/app/[orgSlug]/setup/job-roles/actions";
import { confirmJobRolesAction } from "@/app/[orgSlug]/staff/[userId]/roles/actions";
import { JobForm, JobImportForm, StarterForm } from "./job-roles-forms";
import { PersonRolesForm } from "./person-roles-form";

vi.mock("@/app/[orgSlug]/setup/job-roles/actions", () => ({
  importJobsAction: vi.fn(),
  saveJobRolesAction: vi.fn(),
  startJobRolesAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/staff/[userId]/roles/actions", () => ({
  confirmJobRolesAction: vi.fn(),
}));

const role = (role_id: string, more: Partial<JobRole> = {}): JobRole => ({
  ask_first: false,
  high_risk: false,
  name: role_id,
  reach: "department",
  role_id,
  ...more,
});

const PLAN: JobRolesPlan = {
  add: [
    role("Observer"),
    role("Approver", {
      ask_first: true,
      high_risk: true,
      high_risk_permissions: ["Send warnings"],
    }),
  ],
  configured: true,
  department_id: "gms",
  grade_id: "SENIOR",
  grade_label: "Senior",
  remove: [{ ...role("Clerk"), assignment_id: "held-1" }],
  revision: "r1",
  review: [{ ...role("Driver"), assignment_id: "held-2" }],
};
const ticks = () =>
  screen
    .getAllByRole<HTMLInputElement>("checkbox")
    .map((box) => [box.name, box.value, box.checked]);
const CODE = /Authenticator code/u;
const CONFIRM = { name: "Confirm the ticked roles" };

async function press(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(() => Promise.resolve());
}

beforeEach(() => {
  vi.mocked(confirmJobRolesAction).mockReset();
  vi.mocked(saveJobRolesAction).mockReset();
});

it("ticks the usual roles, never a high-risk one, and leaves the others alone", () => {
  render(
    <PersonRolesForm orgSlug="gaa" plan={PLAN} preview={false} userId="ada" />
  );
  expect(ticks()).toEqual([
    ["add", "Observer", true],
    ["add", "Approver", false],
    ["remove", "held-1", true],
  ]);
  expect(screen.getByText("High risk: Send warnings.")).toBeVisible();
  expect(screen.getByText("Driver")).toBeVisible();
});

it("only shows what another job would change", () => {
  render(<PersonRolesForm orgSlug="gaa" plan={PLAN} preview userId="ada" />);
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(screen.queryByRole("button", CONFIRM)).toBeNull();
  expect(screen.getByText("Observer")).toBeVisible();
});

it("keeps the ticks but not the code when it is refused, and starts again with a new proposal", async () => {
  vi.mocked(confirmJobRolesAction).mockResolvedValue({
    attempt: 1,
    message: "That code is not right.",
    status: "error",
  });
  const page = (plan: JobRolesPlan) => (
    <PersonRolesForm orgSlug="gaa" plan={plan} preview={false} userId="ada" />
  );
  const { rerender } = render(page(PLAN));
  fireEvent.click(screen.getByRole("checkbox", { name: "Observer" }));
  fireEvent.change(screen.getByLabelText(CODE), {
    target: { value: "123456" },
  });
  await press(CONFIRM.name);
  const data = vi.mocked(confirmJobRolesAction).mock.calls[0]?.[3];
  expect(data?.getAll("add")).toEqual([]);
  expect(data?.getAll("remove")).toEqual(["held-1"]);
  expect(data?.get("code")).toBe("123456");
  expect(screen.getByRole("alert")).toHaveTextContent("not right");
  expect(screen.getByRole("checkbox", { name: "Observer" })).not.toBeChecked();
  expect(screen.getByLabelText(CODE)).toHaveValue("");

  rerender(page({ ...PLAN, revision: "r2" }));
  expect(screen.getByRole("checkbox", { name: "Observer" })).toBeChecked();
  expect(screen.getByRole("alert")).toHaveTextContent("not right");
});

it("says what was done also when nothing is left to confirm", async () => {
  vi.mocked(confirmJobRolesAction).mockResolvedValue({
    attempt: 1,
    message: "Saved: given Observer.",
    status: "done",
  });
  const { rerender } = render(
    <PersonRolesForm orgSlug="gaa" plan={PLAN} preview={false} userId="ada" />
  );
  await press(CONFIRM.name);
  rerender(
    <PersonRolesForm
      orgSlug="gaa"
      plan={{ ...PLAN, add: [], remove: [], revision: "r2" }}
      preview={false}
      userId="ada"
    />
  );
  expect(screen.getByRole("status")).toHaveTextContent("given Observer");
  expect(screen.queryByRole("button", CONFIRM)).toBeNull();
});

it("sends a job's whole list", async () => {
  vi.mocked(saveJobRolesAction).mockResolvedValue({
    attempt: 1,
    message: "Saved.",
    status: "done",
  });
  const job = {
    department_id: "gms",
    grade_id: "SENIOR",
    grade_label: "Senior",
    includes_grade_ids: ["OLD"],
    membership_roles: [],
    revision: "r1",
    roles: [role("Observer", { ask_first: true })],
  };
  render(
    <JobForm
      job={job}
      list={{
        choices: [role("Observer"), role("Clerk")],
        jobs: [
          job,
          { ...job, grade_id: "JUNIOR", grade_label: "Junior" },
          { ...job, department_id: "ats", grade_id: "X", grade_label: "X" },
        ],
        membership_choices: [],
        starter_department_ids: [],
      }}
      orgSlug="gaa"
    />
  );
  fireEvent.click(screen.getByLabelText("Junior"));
  fireEvent.click(screen.getByLabelText("Clerk"));
  await press("Save list");
  const data = vi.mocked(saveJobRolesAction).mock.calls[0]?.[2];
  // A job that is no longer active stays included until somebody unticks it.
  expect(data?.getAll("includes")).toEqual(["JUNIOR", "OLD"]);
  expect(data?.getAll("role")).toEqual(["Observer", "Clerk"]);
  expect(data?.getAll("ask")).toEqual(["Observer"]);
  expect(data?.get("revision")).toBe("r1");
  expect(screen.queryByLabelText("X")).toBeNull();
});

it("does not tick a job that may be there under another code", () => {
  render(
    <JobImportForm
      department={{
        department_id: "gms",
        missing: [
          { code: "NEW", label: "New", maybe_same: [] },
          {
            code: "SAME",
            label: "Same",
            maybe_same: [{ code: "TYPED", is_active: true, label: "Typed" }],
          },
        ],
        name: "Met Office",
        not_in_structure: [],
        present: 2,
        switched_off: [],
      }}
      orgSlug="gaa"
    />
  );
  expect(ticks()).toEqual([
    ["job", "NEW", true],
    ["job", "SAME", false],
  ]);
});

it("keeps the answer when the last missing job was added", async () => {
  vi.mocked(importJobsAction).mockResolvedValue({
    attempt: 1,
    message: "1 job added.",
    status: "done",
  });
  const department = {
    department_id: "gms",
    missing: [{ code: "NEW", label: "New", maybe_same: [] }],
    name: "Met Office",
    not_in_structure: [],
    present: 2,
    switched_off: [],
  };
  const { rerender } = render(
    <JobImportForm department={department} orgSlug="gaa" />
  );
  fireEvent.click(
    screen.getByRole("button", {
      hidden: true,
      name: "Add the ticked jobs to Met Office",
    })
  );
  await screen.findByText("1 job added.");
  rerender(
    <JobImportForm department={{ ...department, missing: [] }} orgSlug="gaa" />
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "Met Office: 1 job added."
  );
  expect(screen.queryByRole("button")).toBeNull();
});

it("keeps the answer when the ready-made list is used up", async () => {
  vi.mocked(startJobRolesAction).mockResolvedValue({
    attempt: 1,
    message: "Ready-made list saved.",
    status: "done",
  });
  const form = { departmentId: "sec", name: "Security", orgSlug: "gaa" };
  const { rerender } = render(<StarterForm {...form} offered />);
  fireEvent.click(
    screen.getByRole("button", { name: "Use the ready-made list for Security" })
  );
  await screen.findByText("Ready-made list saved.");
  rerender(<StarterForm {...form} offered={false} />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "Ready-made list saved."
  );
  expect(screen.queryByRole("button")).toBeNull();
});
