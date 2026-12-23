import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import type { ProblemStatus } from "@/lib/janitorial/problems";
import { toProblemViews } from "@/lib/janitorial/problems";
import {
  openProblem,
  sortedProblem,
  staffList,
  terminal,
  tower,
  visitorProblem,
} from "@/lib/janitorial/test-fixtures";
import { ProblemDesk } from "./problem-desk";

const BASE = "http://localhost";
const NOW = "2027-01-12T13:48:00Z";
const SORT = `${BASE}/api/v1/janitorial/problems/:id/resolve`;
const PHOTO = `${BASE}/api/v1/janitorial/problems/:id/photos/:photo/link`;

const BROKEN = "Something broken, Restrooms";
const EMPTY_SOAP = "Supplies empty, Whole building";
const NOTE = "Note (optional)";
const MARK = "Mark as sorted";
const FIRST_PHOTO = /^Photo 1 of 2, /u;
const SECOND_PHOTO = /^Photo 2 of 2, /u;
const SORTED_AT = /^Sorted 11:42\sam$/u;
const MARIA = /9:12\sam, reported by Maria Joseph\./u;
const VISITOR = /reported by a visitor/u;
const PHOTO_COUNT = /2 photos/u;
const ONLY_PHOTO = /^Photo 1 of 1, /u;
const NOTHING_NEW = /^No new problems\./u;
const MARIA_REPORTED = /Maria Joseph reported it/u;

let sent: unknown;
let links = 0;
const server = setupServer(
  http.get(PHOTO, ({ params }) => {
    links += 1;
    return HttpResponse.json({
      expiresIn: 300,
      url: `https://photos.example.test/${params.photo}?signature=${links}`,
    });
  }),
  http.post(SORT, async ({ request }) => {
    sent = await request.json();
    return HttpResponse.json(sortedProblem);
  })
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.clearAllMocks();
  sent = undefined;
  links = 0;
});

const reports = [openProblem, visitorProblem];

function desk({
  page = 1,
  problems = reports,
  selectedId = null,
  status = "open",
}: {
  page?: number;
  problems?: (typeof openProblem)[];
  selectedId?: string | null;
  status?: ProblemStatus;
}) {
  return (
    <ProblemDesk
      now={NOW}
      page={page}
      problems={toProblemViews(problems, [terminal, tower], staffList.staff)}
      selectedId={selectedId}
      status={status}
    />
  );
}

function renderDesk(props: Parameters<typeof desk>[0] = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrap = (next: Parameters<typeof desk>[0]) => (
    <QueryClientProvider client={client}>{desk(next)}</QueryClientProvider>
  );
  const view = render(wrap(props));
  return {
    show: (next: Parameters<typeof desk>[0]) => view.rerender(wrap(next)),
  };
}

describe("the list", () => {
  it("names the problem, the place and the photos, and marks the chosen one", () => {
    renderDesk({ selectedId: openProblem.id });

    const list = screen.getByRole("region", { name: "New, 2" });
    const [broken, soap] = within(list).getAllByRole("link");
    expect(broken).toHaveTextContent("Something broken");
    expect(broken).toHaveTextContent("Restrooms, Air Terminal Building (ATB)");
    expect(broken).toHaveTextContent(PHOTO_COUNT);
    expect(broken).toHaveAttribute("aria-current", "true");
    expect(broken).toHaveAttribute(
      "href",
      `/janitor/problems?problem=${openProblem.id}`
    );
    expect(soap).not.toHaveTextContent("photo");
    expect(soap).not.toHaveAttribute("aria-current");
  });

  it.each([
    ["nothing is new", "open" as const, 1, NOTHING_NEW],
    [
      "nothing was sorted yet",
      "resolved" as const,
      1,
      "No sorted problems yet.",
    ],
    ["there is no older page", "resolved" as const, 2, "No older problems."],
  ])("says that %s", (_case, status, page, words) => {
    renderDesk({ page, problems: [], status });
    expect(screen.getByText(words)).toBeInTheDocument();
  });
});

describe("one report", () => {
  it("shows who reported it, the words and the private photos", async () => {
    renderDesk({ selectedId: openProblem.id });

    expect(screen.getByRole("heading", { name: BROKEN })).toBeInTheDocument();
    expect(screen.getByText(MARIA)).toBeInTheDocument();
    expect(
      screen.getByText("The left tap does not close.")
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("img", { name: FIRST_PHOTO })
    ).toHaveAttribute(
      "src",
      expect.stringContaining(`/${openProblem.photos[0]?.id}?signature=`)
    );
    expect(
      await screen.findByRole("img", { name: SECOND_PHOTO })
    ).toBeInTheDocument();
  });

  it("names nobody for a visitor's report", () => {
    renderDesk({ selectedId: visitorProblem.id });
    expect(screen.getByText(VISITOR)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Photos" })).toBeNull();
  });

  it("offers a photo again when its link was refused", async () => {
    server.use(
      http.get(PHOTO, () => new HttpResponse(null, { status: 503 }), {
        once: true,
      })
    );
    renderDesk({
      problems: [{ ...openProblem, photos: openProblem.photos.slice(0, 1) }],
      selectedId: openProblem.id,
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Try Photo 1 of 1 again" })
    );
    expect(
      await screen.findByRole("img", { name: ONLY_PHOTO })
    ).toBeInTheDocument();
  });

  it("asks for a new link when the old one ran out", async () => {
    renderDesk({ selectedId: openProblem.id });
    const photo = await screen.findByRole("img", { name: FIRST_PHOTO });
    const before = photo.getAttribute("src");
    fireEvent.error(photo);

    fireEvent.click(
      screen.getByRole("button", { name: "Try Photo 1 of 2 again" })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("img", { name: FIRST_PHOTO }).getAttribute("src")
      ).not.toBe(before)
    );
  });

  it("moves the keyboard to the report that was opened, and back to the list", () => {
    const { show } = renderDesk();
    show({ selectedId: openProblem.id });
    expect(screen.getByRole("heading", { name: BROKEN })).toHaveFocus();
    show({ selectedId: null });
    expect(screen.getByRole("heading", { name: "New, 2" })).toHaveFocus();
  });

  it("explains a link to a report that left the list", () => {
    renderDesk({ selectedId: "gone" });
    expect(
      screen.getByRole("heading", { name: "This problem is not in this list" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Look in Sorted" })
    ).toHaveAttribute("href", "/janitor/problems?status=resolved&problem=gone");
  });
});

describe("marking a report as sorted", () => {
  it("sends the note, keeps the answer open and takes the report off the list", async () => {
    const { show } = renderDesk({ selectedId: openProblem.id });
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: " New washer fitted. " },
    });
    fireEvent.click(screen.getByRole("button", { name: MARK }));

    expect(await screen.findByText(SORTED_AT)).toBeInTheDocument();
    expect(sent).toEqual({ note: "New washer fitted." });
    expect(screen.getByText("New washer fitted.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: MARK })).toBeNull();
    expect(screen.getByRole("region", { name: "New, 1" })).toBeInTheDocument();
    expect(router.refresh).toHaveBeenCalledOnce();

    // The refreshed list no longer has it.
    show({ problems: [visitorProblem], selectedId: openProblem.id });
    expect(screen.getByText(SORTED_AT)).toBeInTheDocument();
  });

  it("sends no note when only spaces were typed", async () => {
    renderDesk({ selectedId: openProblem.id });
    fireEvent.change(screen.getByLabelText(NOTE), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: MARK }));

    await screen.findByText(SORTED_AT);
    expect(sent).toEqual({ note: null });
  });

  it.each([
    [
      "the reason of the API",
      () =>
        HttpResponse.json(
          { detail: "This problem is already resolved" },
          { status: 409 }
        ),
      "This problem is already resolved",
    ],
    [
      "that it was not saved without a connection",
      () => HttpResponse.error(),
      "The problem was not marked as sorted. Try again.",
    ],
  ])("shows %s and keeps the note", async (_case, answer, words) => {
    server.use(http.post(SORT, answer));
    renderDesk({ selectedId: openProblem.id });
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "New washer fitted." },
    });
    fireEvent.click(screen.getByRole("button", { name: MARK }));

    expect(await screen.findByText(words)).toHaveAttribute("role", "alert");
    expect(screen.getByLabelText(NOTE)).toHaveValue("New washer fitted.");
    expect(screen.getByRole("button", { name: MARK })).toBeEnabled();
    expect(screen.getByRole("region", { name: "New, 2" })).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("keeps a typed note while another report is looked at", () => {
    const { show } = renderDesk({ selectedId: openProblem.id });
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "Washer ordered" },
    });
    show({ selectedId: visitorProblem.id });
    expect(
      screen.getByRole("heading", { name: EMPTY_SOAP })
    ).toBeInTheDocument();
    expect(screen.getByLabelText(NOTE)).toHaveValue("");
    show({ selectedId: openProblem.id });
    expect(screen.getByLabelText(NOTE)).toHaveValue("Washer ordered");
  });
});

describe("the sorted list", () => {
  it("shows the answer and what happened, and nothing to press", () => {
    renderDesk({
      problems: [sortedProblem],
      selectedId: sortedProblem.id,
      status: "resolved",
    });
    expect(screen.getByRole("region", { name: "Sorted" })).toBeInTheDocument();
    expect(screen.getByText(SORTED_AT)).toBeInTheDocument();
    expect(screen.getByText("New washer fitted.")).toBeInTheDocument();
    expect(screen.getByText(MARIA_REPORTED)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: MARK })).toBeNull();
  });
});
