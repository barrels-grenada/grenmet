import { configureApiClient } from "@barrelsgd/api-client";
import { SessionUserProvider } from "@barrelsgd/auth";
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
  handledProblem,
  lateProblem,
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
const TAKE = `${BASE}/api/v1/janitorial/problems/:id/acknowledge`;
const PHOTO = `${BASE}/api/v1/janitorial/problems/:id/photos/:photo/link`;

const BROKEN = "Something broken, Restrooms";
const EMPTY_SOAP = "Supplies empty, Whole building";
const NOTE = "Note (optional)";
const MARK = "Mark as sorted";
const HANDLE = "I am handling this";
const TAKE_OVER = "Take it over";
const ANN_HAS_IT = /^Ann Charles is handling this since 9:30\sam$/u;
const HALF_PAST_NINE = /^9:30\sam:/u;
const ANN_TOOK_IT = /Ann Charles took it on/u;
const FIRST_PHOTO = /^Photo 1 of 2, /u;
const SECOND_PHOTO = /^Photo 2 of 2, /u;
const SORTED_AT = /^Sorted 11:42\sam by Ann Charles$/u;
const SENT_LATE =
  /9:12\sam, reported by Maria Joseph\. Sent late, seen at 8:40\sam\./u;
const SORTED_YESTERDAY = /^Sorted yesterday, 11:42\sam by Ann Charles$/u;
const ARRIVED = /^9:12\sam: The report arrived, sent late$/u;
const SAW_IT = /^8:40\sam: Maria Joseph reported it$/u;
const ANN_SORTED = /^11:42\sam: Ann Charles marked it as sorted$/u;
const MARIA = /9:12\sam, reported by Maria Joseph\./u;
const VISITOR = /reported by a visitor/u;
const PHOTO_COUNT = /2 photos/u;
const ONLY_PHOTO = /^Photo 1 of 1, /u;
const NOTHING_NEW = /^No new problems\./u;
const MARIA_REPORTED = /Maria Joseph reported it/u;

let sent: unknown;
let links = 0;
let taken: string[] = [];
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
  }),
  http.post(TAKE, ({ params }) => {
    taken.push(String(params.id));
    return HttpResponse.json(handledProblem);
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
  taken = [];
});

const reports = [openProblem, visitorProblem];

function desk({
  page = 1,
  partial = false,
  problems = reports,
  selectedId = null,
  status = "open",
}: {
  page?: number;
  partial?: boolean;
  problems?: (typeof openProblem)[];
  selectedId?: string | null;
  status?: ProblemStatus;
}) {
  return (
    <ProblemDesk
      now={NOW}
      page={page}
      partial={partial}
      problems={toProblemViews(problems, [terminal, tower], staffList.staff)}
      selectedId={selectedId}
      status={status}
    />
  );
}

function renderDesk(
  props: Parameters<typeof desk>[0] = {},
  signedIn = "Ann Charles"
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrap = (next: Parameters<typeof desk>[0]) => (
    <SessionUserProvider
      user={{
        email: "ann@example.com",
        is_active: true,
        is_superuser: false,
        full_name: signedIn,
        id: "9c1e0d9c-8b7a-4f6e-9d5c-4b3a2f1e0d9c",
      }}
    >
      <QueryClientProvider client={client}>{desk(next)}</QueryClientProvider>
    </SessionUserProvider>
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

describe("a report from yesterday", () => {
  it("writes the day small inside the sentence", () => {
    renderDesk({
      problems: [{ ...sortedProblem, resolvedAt: "2027-01-11T15:42:00Z" }],
      selectedId: sortedProblem.id,
      status: "resolved",
    });
    expect(screen.getByText(SORTED_YESTERDAY)).toBeInTheDocument();
  });
});

describe("a report that waited for signal", () => {
  it("says so in the list and when it was seen in the report", () => {
    renderDesk({ problems: [lateProblem], selectedId: lateProblem.id });
    const list = screen.getByRole("region", { name: "New, 1" });
    expect(within(list).getByRole("link")).toHaveTextContent("am, sent late");
    expect(screen.getByText(SENT_LATE)).toBeInTheDocument();
  });

  it("keeps both times in the history, in the order they happened", () => {
    renderDesk({
      problems: [{ ...sortedProblem, scannedAt: lateProblem.scannedAt }],
      selectedId: sortedProblem.id,
      status: "resolved",
    });
    const steps = within(screen.getByRole("list", { name: "What happened" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(steps).toEqual([
      expect.stringMatching(SAW_IT),
      expect.stringMatching(ARRIVED),
      expect.stringMatching(ANN_SORTED),
    ]);
  });
});

describe("taking a report on", () => {
  it("saves who has it, and moves it to the reports in hand", async () => {
    const { show } = renderDesk({ selectedId: openProblem.id });
    fireEvent.click(screen.getByRole("button", { name: HANDLE }));

    expect(await screen.findByText(ANN_HAS_IT)).toBeInTheDocument();
    expect(taken).toEqual([openProblem.id]);
    expect(screen.getByRole("region", { name: "New, 1" })).toBeInTheDocument();
    const inHand = screen.getByRole("region", { name: "Being handled, 1" });
    expect(within(inHand).getByRole("link")).toHaveTextContent(
      "With Ann Charles for 18 min"
    );
    // It can still be sorted, and is not offered to the same person again.
    expect(screen.getByRole("button", { name: MARK })).toBeEnabled();
    expect(screen.queryByRole("button", { name: HANDLE })).toBeNull();
    expect(screen.queryByRole("button", { name: TAKE_OVER })).toBeNull();
    expect(router.refresh).toHaveBeenCalledOnce();

    // Once the list is read again, the list is right, not the saved answer.
    show({ problems: [openProblem], selectedId: openProblem.id });
    expect(screen.getByRole("button", { name: HANDLE })).toBeInTheDocument();
  });

  it("lets another supervisor take it over", async () => {
    renderDesk(
      { problems: [handledProblem], selectedId: handledProblem.id },
      "Lyn Peters"
    );
    expect(screen.getByText(ANN_HAS_IT)).toBeInTheDocument();
    expect(
      screen.getByText("No new problems.", { exact: false })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: TAKE_OVER }));
    await waitFor(() => expect(taken).toEqual([handledProblem.id]));
  });

  it("offers takeover when another supervisor has the same name", () => {
    const other = { ...handledProblem, handledByMe: false };
    renderDesk({ problems: [other], selectedId: other.id }, "Ann Charles");
    expect(screen.getByText(ANN_HAS_IT)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: TAKE_OVER })).toBeEnabled();
  });

  it("says when it was not saved, and leaves the report new", async () => {
    server.use(http.post(TAKE, () => HttpResponse.error()));
    renderDesk({ selectedId: openProblem.id });
    fireEvent.click(screen.getByRole("button", { name: HANDLE }));

    expect(
      await screen.findByText(
        "It was not saved that you are handling this. Try again."
      )
    ).toHaveAttribute("role", "alert");
    expect(screen.getByRole("region", { name: "New, 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: HANDLE })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps who had it in the history once it is sorted", () => {
    const { resolutionNote, resolvedAt, status } = sortedProblem;
    const sortedAnswer = { resolutionNote, resolvedAt, status };
    renderDesk({
      problems: [{ ...handledProblem, ...sortedAnswer }],
      selectedId: handledProblem.id,
      status: "resolved",
    });
    expect(screen.getByText(ANN_TOOK_IT)).toHaveTextContent(HALF_PAST_NINE);
  });

  it("says so when a report has no text", () => {
    renderDesk({
      problems: [{ ...openProblem, description: "" }],
      selectedId: openProblem.id,
    });
    expect(screen.getByText("Reported without a text.")).toBeInTheDocument();
  });

  it("tells who reads the note", () => {
    renderDesk({ selectedId: openProblem.id });
    expect(
      screen.getByText("Only supervisors read this note.", { exact: false })
    ).toBeInTheDocument();
  });

  it("rules out no new problem when there are other pages", () => {
    const { show } = renderDesk({ partial: true, problems: [handledProblem] });
    expect(
      screen.getByText("None on this page. Look at the other pages too.")
    ).toBeInTheDocument();
    show({ page: 2, partial: true, problems: [] });
    expect(
      screen.getByText("No reports on this page. Go back to the newer ones.")
    ).toBeInTheDocument();
    expect(screen.queryByText(NOTHING_NEW)).toBeNull();
    show({ partial: true });
    expect(
      screen.getByRole("region", { name: "New, 2 or more" })
    ).toBeInTheDocument();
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
    expect(screen.queryByRole("region", { name: "Your note" })).toBeNull();

    // The refreshed list no longer has it.
    show({ problems: [visitorProblem], selectedId: openProblem.id });
    expect(screen.getByText(SORTED_AT)).toBeInTheDocument();
  });

  it("takes no more words into the note while it is being saved", async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    // Falls through to the usual answer once it is let go.
    server.use(http.post(SORT, () => held));
    renderDesk({ selectedId: openProblem.id });
    fireEvent.click(screen.getByRole("button", { name: MARK }));
    await waitFor(() =>
      expect(screen.getByLabelText(NOTE)).toHaveAttribute("readonly")
    );
    answer();
    await screen.findByText(SORTED_AT);
  });

  it("lets a note be changed after a failed save", async () => {
    server.use(http.post(SORT, () => HttpResponse.error()));
    renderDesk({ selectedId: openProblem.id });
    fireEvent.click(screen.getByRole("button", { name: MARK }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText(NOTE)).not.toHaveAttribute("readonly");
  });

  it("sends no note when only spaces were typed", async () => {
    renderDesk({ selectedId: openProblem.id });
    fireEvent.change(screen.getByLabelText(NOTE), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: MARK }));

    await screen.findByText(SORTED_AT);
    expect(sent).toEqual({ note: null });
  });

  it("refreshes the stale report after another supervisor sorts it", async () => {
    const resolve = vi.fn(() =>
      HttpResponse.json(
        { detail: "This problem is already resolved" },
        { status: 409 }
      )
    );
    server.use(http.post(SORT, resolve));
    const { show } = renderDesk(
      { problems: [handledProblem], selectedId: handledProblem.id },
      "Lyn Peters"
    );
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "New washer fitted." },
    });
    fireEvent.click(screen.getByRole("button", { name: MARK }));

    expect(
      await screen.findByText("This problem is already resolved")
    ).toHaveAttribute("role", "alert");
    expect(screen.getByLabelText(NOTE)).toHaveValue("New washer fitted.");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());

    show({ problems: [], selectedId: handledProblem.id });
    expect(
      screen.queryByRole("region", { name: "Being handled, 1" })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: MARK })).toBeNull();
    expect(screen.queryByRole("button", { name: TAKE_OVER })).toBeNull();
    const kept = () => screen.getByRole("region", { name: "Your note" });
    expect(kept()).toHaveTextContent("New washer fitted.");
    expect(
      screen.getByRole("link", { name: "Look in Sorted" })
    ).toHaveAttribute(
      "href",
      `/janitor/problems?status=resolved&problem=${handledProblem.id}`
    );
    show({
      problems: [{ ...sortedProblem, id: handledProblem.id }],
      selectedId: handledProblem.id,
      status: "resolved",
    });
    expect(kept()).toHaveTextContent("New washer fitted.");
    expect(resolve).toHaveBeenCalledOnce();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows that it was not saved without a connection and keeps the note", async () => {
    server.use(http.post(SORT, () => HttpResponse.error()));
    renderDesk({ selectedId: openProblem.id });
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "New washer fitted." },
    });
    fireEvent.click(screen.getByRole("button", { name: MARK }));

    expect(
      await screen.findByText(
        "The problem was not marked as sorted. Try again."
      )
    ).toHaveAttribute("role", "alert");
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
