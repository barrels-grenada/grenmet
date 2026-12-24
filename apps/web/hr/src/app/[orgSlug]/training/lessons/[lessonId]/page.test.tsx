import type { TrainingLessonDetail } from "@barrelsgd/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeLessonTextAction } from "@/app/[orgSlug]/training/lessons/actions";
import { loadLesson } from "@/lib/hr-lessons";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { lessonsOn } from "@/lib/lessons-switch";
import LessonPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "ada@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/lessons-switch", () => ({ lessonsOn: vi.fn(async () => true) }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-lessons", () => ({ loadLesson: vi.fn() }));
vi.mock("@/app/[orgSlug]/training/lessons/actions", () => ({
  endCourseItemAction: vi.fn(),
  saveLessonAction: vi.fn(),
  savePathAction: vi.fn(),
  writeLessonTextAction: vi.fn(),
}));

const LESSON: TrainingLessonDetail = {
  body: "## Steps\n1. Press **Save**.\n2. <img src=x onerror=alert(1)>",
  can_set: false,
  department: { id: "met", name: "Met" },
  has_text: true,
  id: "33333333-3333-4333-8333-333333333333",
  link_url: null,
  minutes: 5,
  number: 3,
  recording_url: "https://recordings.example.org/3",
  title: "Made-up lesson",
};
const RECORDING = /^Watch the recording/u;

async function open(changes: Partial<TrainingLessonDetail> = {}) {
  vi.mocked(loadLesson).mockResolvedValue({
    ok: true,
    value: { ...LESSON, ...changes },
  });
  render(await page());
}

const page = () =>
  LessonPage({
    params: Promise.resolve({ lessonId: LESSON.id, orgSlug: "gaa" }),
  });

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

describe("Lesson (/<orgSlug>/training/lessons/<lessonId>)", () => {
  it("shows the text as elements and never reads HTML in it", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Steps" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Save").tagName).toBe("STRONG");
    expect(
      screen.getByText("<img src=x onerror=alert(1)>")
    ).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: RECORDING })).toHaveAttribute(
      "href",
      "https://recordings.example.org/3"
    );
    expect(screen.queryByLabelText("Text")).not.toBeInTheDocument();
  });

  it("keeps what was typed when saving fails", async () => {
    vi.mocked(writeLessonTextAction).mockResolvedValue({
      message: "Could not save.",
      status: "error",
    });
    await open({ body: null, can_set: true, has_text: false });
    const field = screen.getByRole("textbox", { hidden: true });
    fireEvent.change(field, { target: { value: "Long work" } });
    fireEvent.click(
      screen.getByRole("button", { hidden: true, name: "Save text" })
    );
    await waitFor(() =>
      expect(screen.getByText("Could not save.")).toBeInTheDocument()
    );
    expect(field).toHaveValue("Long work");
  });

  it("is not there while the lessons are switched off", async () => {
    vi.mocked(lessonsOn).mockResolvedValueOnce(false);
    await expect(page()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("says when the lesson is not for this person", async () => {
    vi.mocked(loadLesson).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await page());
    expect(screen.getByRole("alert")).toHaveTextContent("another department");
  });
});
