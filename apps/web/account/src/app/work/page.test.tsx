// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const work = vi.hoisted(() => ({
  listMyWork: vi.fn(),
  listWorkApps: vi.fn(),
  readWorkAccess: vi.fn(),
}));
vi.mock("@/lib/work", () => work);
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok",
    email: "kim@example.com",
    name: "Kim Alexander",
    userId: "kim",
  })),
}));
vi.mock("@/components/account-page", () => ({
  AccountPage: ({
    children,
    step,
    title,
  }: {
    children: React.ReactNode;
    step?: string;
    title: string;
  }) => (
    <main>
      <p>{step}</p>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));

import WorkPage from "./page";

const PLACE = {
  department_name: "Front desk",
  grade_label: "Shift supervisor",
  organisation_id: "harbour",
  organisation_name: "Harbour Hotel",
  position: null,
  supervisor_name: "Marlon Pierre",
};
const HR = { href: "https://hr.staging.barrels.gd", name: "HR" };
const ASK_MARLON = /Ask Marlon Pierre/u;
const OTHERS_PAY = /other people’s pay/u;
const NOT_ON_A_LIST = /No organisation has you on its staff list/u;

async function show(params: Record<string, string> = {}) {
  render(await WorkPage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  work.listMyWork.mockResolvedValue([PLACE]);
  work.listWorkApps.mockResolvedValue([HR]);
  work.readWorkAccess.mockResolvedValue({
    is_superuser: false,
    permission_keys: ["roster.view", "leave.request.action", "hr.unheard.of"],
  });
});
afterEach(cleanup);

it("tells a new person where they work, whom to ask and what they can do", async () => {
  await show({ new: "1" });
  expect(
    screen.getByRole("heading", { name: "You’re set, Kim" })
  ).toBeInTheDocument();
  expect(screen.getByText("Step 4 of 4")).toBeInTheDocument();
  expect(screen.getByText("Harbour Hotel, Front desk")).toBeInTheDocument();
  expect(screen.getByText("Shift supervisor")).toBeInTheDocument();
  expect(screen.getByText(ASK_MARLON)).toBeInTheDocument();
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent)
  ).toEqual(["See the roster", "Answer leave requests"]);
  expect(screen.getByText(OTHERS_PAY)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open HR" })).toHaveAttribute(
    "href",
    HR.href
  );
});

it("is a plain page on every later visit", async () => {
  await show();
  expect(
    screen.getByRole("heading", { name: "Your work" })
  ).toBeInTheDocument();
  expect(screen.queryByText("Step 4 of 4")).toBeNull();
});

it("says nothing about pay to somebody who does see it", async () => {
  work.readWorkAccess.mockResolvedValue({
    is_superuser: false,
    permission_keys: ["hr.payroll.read.amounts"],
  });
  await show();
  expect(screen.queryByText(OTHERS_PAY)).toBeNull();
});

it("makes no promise about access it could not read", async () => {
  work.readWorkAccess.mockResolvedValue(null);
  await show();
  expect(screen.queryByText(OTHERS_PAY)).toBeNull();
  expect(screen.queryByRole("listitem")).toBeNull();
});

it("explains itself to somebody who is on no staff list", async () => {
  work.listMyWork.mockResolvedValue([]);
  await show({ new: "1" });
  expect(screen.getByText(NOT_ON_A_LIST)).toBeInTheDocument();
  expect(screen.queryByText("What you can do")).toBeNull();
});
