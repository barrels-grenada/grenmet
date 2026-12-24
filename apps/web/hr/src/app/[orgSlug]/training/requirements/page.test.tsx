import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadTrainingRequirements } from "@/lib/hr-training";
import { lessonsOn } from "@/lib/lessons-switch";
import RequirementsPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/lessons-switch", () => ({ lessonsOn: vi.fn(async () => true) }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-training", () => ({ loadTrainingRequirements: vi.fn() }));
vi.mock("@/app/[orgSlug]/training/requirements/actions", () => ({}));

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Grenada Airports Authority",
        scope: "ALL",
        slug: "gaa",
      },
    ],
  });
});

describe("Required training (/<orgSlug>/training/requirements)", () => {
  it.each([true, false])("has a tab for the lessons: %s", async (on) => {
    vi.mocked(lessonsOn).mockResolvedValueOnce(on);
    vi.mocked(loadTrainingRequirements).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(
      await RequirementsPage({ params: Promise.resolve({ orgSlug: "gaa" }) })
    );
    expect(screen.queryAllByRole("link", { name: "Lessons" })).toHaveLength(
      on ? 1 : 0
    );
  });
});
