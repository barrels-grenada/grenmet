import { SessionUserProvider } from "@barrelsgd/auth";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
  getJanitorialProblems: vi.fn(),
  getJanitorialStaff: vi.fn(),
}));
vi.mock("@/db/janitorial/queries", () => queries);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import {
  catalogue,
  managerAccess,
  noAccess,
  openProblem,
  sortedProblem,
  staffList,
  viewerAccess,
  visitorProblem,
} from "@/lib/janitorial/test-fixtures";
import JanitorProblemsPage from "./page";

async function renderPage(
  params: Record<string, string> = {},
  { access = managerAccess, problems = [openProblem, visitorProblem] } = {}
) {
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  queries.getJanitorialProblems.mockResolvedValue(problems);
  queries.getJanitorialStaff.mockResolvedValue(staffList);
  const page = await JanitorProblemsPage({
    searchParams: Promise.resolve(params),
  });
  render(
    <SessionUserProvider
      user={{
        email: "ann@example.com",
        is_active: true,
        is_superuser: false,
        full_name: "Ann Charles",
        id: "9c1e0d9c-8b7a-4f6e-9d5c-4b3a2f1e0d9c",
      }}
    >
      <QueryClientProvider client={new QueryClient()}>
        {page as ReactNode}
      </QueryClientProvider>
    </SessionUserProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("JanitorProblemsPage", () => {
  it("opens on the new reports of every building the supervisor has", async () => {
    await renderPage();

    expect(queries.getJanitorialProblems).toHaveBeenCalledWith({
      limit: 200,
      offset: 0,
      status: "open",
    });
    expect(queries.getJanitorialCatalogue).toHaveBeenCalledWith();
    expect(screen.getByRole("tab", { name: "Open" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(screen.getByRole("region", { name: "New, 2" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });

  it("opens the report in the URL", async () => {
    await renderPage({ problem: visitorProblem.id });
    expect(
      screen.getByRole("heading", { name: "Supplies empty, Whole building" })
    ).toBeInTheDocument();
  });

  it("pages the open reports beyond what the API gives at once", async () => {
    const many = Array.from({ length: 200 }, (_, index) => ({
      ...openProblem,
      id: `report-${index}`,
    }));
    await renderPage({}, { problems: many });
    expect(
      screen.getByRole("region", { name: "New, 199 or more" })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Older" })).toHaveAttribute(
      "href",
      "/janitor/problems?page=2"
    );
  });

  it("asks for the next open reports on the second page", async () => {
    await renderPage({ page: "2" }, { problems: [openProblem] });
    expect(queries.getJanitorialProblems).toHaveBeenCalledWith({
      limit: 200,
      offset: 199,
      status: "open",
    });
    expect(screen.getByRole("link", { name: "Newer" })).toHaveAttribute(
      "href",
      "/janitor/problems"
    );
    expect(screen.queryByRole("link", { name: "Older" })).toBeNull();
  });

  it("pages the sorted reports", async () => {
    const many = Array.from({ length: 51 }, (_, index) => ({
      ...sortedProblem,
      id: `report-${index}`,
    }));
    await renderPage({ page: "2", status: "resolved" }, { problems: many });

    expect(queries.getJanitorialProblems).toHaveBeenCalledWith({
      limit: 51,
      offset: 50,
      status: "resolved",
    });
    expect(screen.getByRole("link", { name: "Newer" })).toHaveAttribute(
      "href",
      "/janitor/problems?status=resolved"
    );
    expect(screen.getByRole("link", { name: "Older" })).toHaveAttribute(
      "href",
      "/janitor/problems?status=resolved&page=3"
    );
  });

  it("asks for nothing when the person may not read reports", async () => {
    await renderPage({}, { access: viewerAccess });
    expect(
      screen.getByRole("heading", { name: "Janitor problems access needed" })
    ).toBeInTheDocument();
    expect(queries.getJanitorialProblems).not.toHaveBeenCalled();
  });

  it("explains the missing role", async () => {
    await renderPage({}, { access: noAccess });
    expect(
      screen.getByRole("heading", { name: "Janitor access needed" })
    ).toBeInTheDocument();
    expect(queries.getJanitorialProblems).not.toHaveBeenCalled();
  });
});
