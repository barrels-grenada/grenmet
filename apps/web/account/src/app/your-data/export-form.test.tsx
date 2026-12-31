// @vitest-environment jsdom
import { configureApiClient } from "@barrelsgd/api-client";
import {
  cleanup,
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
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const { confirmItsYouAction, exportProofAction, reportError } = vi.hoisted(
  () => ({
    confirmItsYouAction: vi.fn(),
    exportProofAction: vi.fn(),
    reportError: vi.fn(),
  })
);
vi.mock("@/app/delete-account/actions", () => ({ confirmItsYouAction }));
vi.mock("./actions", () => ({ exportProofAction }));
vi.mock("@/lib/report-error", () => ({ reportError }));

import { ANN, onAnnsPage } from "@/test/on-page";
import { ExportForm } from "./export-form";

// Node has no page to resolve a bare path against; the browser uses its own origin.
const BASE = window.location.origin;
const EXPORT = `${BASE}/api/v1/auth/users/me/export`;
const HTML_BUTTON = /Readable page \(HTML\)/u;
const JSON_BUTTON = /File for another service \(JSON\)/u;
const SAVED = "Your download has started. Look in your downloads folder.";
const HTML_TYPE = /^text\/html/u;
const JSON_TYPE = /^application\/json/u;
const STAFF_ACCOUNT = /^Your staff account needs/u;
const LIMIT_TEXT =
  /five downloads a day\. The next one is possible in about 3 hours\./u;

const FILE_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Disposition": 'attachment; filename="barrels-your-data.html"',
  "X-Content-Type-Options": "nosniff",
};

const server = setupServer();
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterAll(() => server.close());

const saved: { name: string; type: string }[] = [];

function firstSaved(): { name: string; type: string } {
  const first = saved.at(0);
  if (!first) throw new Error("no file was saved");
  return first;
}

beforeEach(() => {
  saved.length = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    saved.push({ name: "", type: blob.type });
    return "blob:mock";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function click(this: HTMLAnchorElement) {
      const last = saved.at(-1);
      if (last) last.name = this.download;
    }
  );
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  vi.restoreAllMocks();
  confirmItsYouAction.mockReset();
  exportProofAction.mockReset();
  reportError.mockReset();
});

function html(): Response {
  return new HttpResponse("<!doctype html><title>Your data</title>", {
    headers: { ...FILE_HEADERS, "Content-Type": "text/html; charset=utf-8" },
  });
}

function json(): Response {
  return HttpResponse.json(
    { format_version: 1, sections: [], not_included: [] },
    {
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="barrels-your-data.json"',
        "X-Content-Type-Options": "nosniff",
      },
    }
  );
}

describe("ExportForm downloads", () => {
  it("asks the same-origin proxy for the page with no token of its own, and saves it", async () => {
    const seen: {
      account: string | null;
      auth: string | null;
      body: unknown;
    }[] = [];
    server.use(
      http.post(EXPORT, async ({ request }) => {
        seen.push({
          account: request.headers.get("x-page-account"),
          body: await request.json(),
          auth: request.headers.get("authorization"),
        });
        return html();
      })
    );
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: HTML_BUTTON }));
    await screen.findByText(SAVED);
    expect(seen).toEqual([
      { account: ANN, auth: null, body: { format: "html" } },
    ]);
    expect(saved).toHaveLength(1);
    expect(firstSaved().name).toBe("barrels-your-data.html");
    expect(firstSaved().type).toMatch(HTML_TYPE);
  });

  it("makes the JSON file for another service, with the name and type the API gives", async () => {
    server.use(http.post(EXPORT, () => json()));
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    await screen.findByText(SAVED);
    expect(firstSaved().name).toBe("barrels-your-data.json");
    expect(firstSaved().type).toMatch(JSON_TYPE);
  });

  it("asks to confirm the identity, then makes the file that was asked for", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(EXPORT, async ({ request }) => {
        bodies.push(await request.json());
        if (bodies.length === 1) {
          return HttpResponse.json(
            {
              code: "recent_sign_in_required",
              detail: "Confirm it is you to download your data.",
            },
            { status: 403 }
          );
        }
        return json();
      })
    );
    exportProofAction.mockResolvedValue({ hasPassword: true, twoStep: false });
    confirmItsYouAction.mockResolvedValue({ ok: true });
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    expect(
      await screen.findByRole("heading", { name: "Confirm it's you" })
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Account password"), {
      target: { value: "example-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    await screen.findByText(SAVED);
    expect(bodies).toEqual([{ format: "json" }, { format: "json" }]);
    expect(firstSaved().name).toBe("barrels-your-data.json");
  });
});

describe("ExportForm refusals", () => {
  it("says five a day and when the next one is possible, from Retry-After", async () => {
    server.use(
      http.post(EXPORT, () =>
        HttpResponse.json(
          { code: "rate_limited", detail: "Too many." },
          { headers: { "Retry-After": "10800" }, status: 429 }
        )
      )
    );
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: HTML_BUTTON }));
    expect(await screen.findByText(LIMIT_TEXT)).toBeInTheDocument();
    expect(saved).toEqual([]);
  });

  it("says one plain sentence for any other failure, and reports it without a value", async () => {
    server.use(
      http.post(EXPORT, () =>
        HttpResponse.json(
          { detail: "Could not use kim.example@example.com" },
          { status: 500 }
        )
      )
    );
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not make your file. Try again in a moment."
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("example.com");
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      "account-export"
    );
    expect(JSON.stringify(reportError.mock.calls)).not.toContain("example.com");
  });

  it("says that the sign-in has ended, and reports nothing", async () => {
    server.use(
      http.post(EXPORT, () =>
        HttpResponse.json(
          { detail: "Authentication required." },
          { status: 401 }
        )
      )
    );
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: HTML_BUTTON }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your sign-in has ended. Sign in again, then download your data."
    );
    expect(reportError).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });
});

describe("ExportForm for a staff account without two-step sign-in", () => {
  const ENROL =
    "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)";
  const AUTHENTICATOR =
    "Sign in again with your authenticator or recovery code before using privileged staff tools";

  async function refuseWith(detail: string): Promise<HTMLElement> {
    server.use(
      http.post(EXPORT, () => HttpResponse.json({ detail }, { status: 403 }))
    );
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    const box = await screen.findByRole("alert");
    expect(box).toHaveTextContent(STAFF_ACCOUNT);
    expect(box).not.toHaveTextContent("in a moment");
    expect(box).not.toHaveTextContent("mfa_enrolment_required");
    expect(exportProofAction).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
    return box;
  }

  it("leads to the setup in Security when there is no authenticator, and reports nothing", async () => {
    await refuseWith(ENROL);
    expect(
      screen.getByRole("link", { name: "Set up two-step verification" })
    ).toHaveAttribute("href", "/security");
    expect(
      screen.queryByRole("button", { name: "Sign in again with your code" })
    ).not.toBeInTheDocument();
  });

  it("puts the sign-in-again form on this page when the sign-in skipped the authenticator", async () => {
    const box = await refuseWith(AUTHENTICATOR);
    const button = within(box).getByRole("button", {
      name: "Sign in again with your code",
    });
    const form = button.closest("form");
    expect(form).toHaveAttribute("action", "/auth/reauth");
    expect(form).toHaveAttribute("method", "post");
    expect(form).toHaveFormValues({ returnTo: "/your-data" });
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it.each([
    [
      "a page of another server",
      () =>
        new HttpResponse("<!doctype html><title>Refused</title>", {
          headers: { "Content-Type": "text/html; charset=utf-8" },
          status: 403,
        }),
    ],
    [
      "an account that is not active yet",
      () =>
        HttpResponse.json(
          { detail: "Finish account activation before continuing" },
          { status: 403 }
        ),
    ],
    [
      "the origin check of the proxy",
      () =>
        HttpResponse.json(
          { detail: "Request origin not allowed." },
          { status: 403 }
        ),
    ],
  ])(
    "does not speak of two-step for another refusal: %s",
    async (_what, answer) => {
      server.use(http.post(EXPORT, answer));
      render(<ExportForm />, onAnnsPage);
      fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "We could not make your file. Try again in a moment."
      );
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      expect(reportError).toHaveBeenCalledTimes(1);
    }
  );
});

describe("ExportForm answers that are not the file", () => {
  it("treats a page of HTML where the JSON file was asked for as a failure", async () => {
    server.use(
      http.post(
        EXPORT,
        () =>
          new HttpResponse("<!doctype html><title>Sign in</title>", {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          })
      )
    );
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not make your file. Try again in a moment."
    );
    expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
    expect(saved).toEqual([]);
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      "account-export"
    );
  });
});

describe("ExportForm sign-in ended during the confirm step", () => {
  it.each([
    [
      "signed-out",
      "Your sign-in has ended. Sign in again, then download your data.",
    ],
    [null, "We could not make your file. Try again in a moment."],
  ])("says what happened to the lookup: %s", async (lookup, message) => {
    server.use(
      http.post(EXPORT, () =>
        HttpResponse.json(
          { code: "recent_sign_in_required", detail: "Confirm it is you." },
          { status: 403 }
        )
      )
    );
    exportProofAction.mockResolvedValue(lookup);
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(
      screen.queryByRole("heading", { name: "Confirm it's you" })
    ).not.toBeInTheDocument();
  });

  it("says the sign-in ended in words that fit a download, not deleting", async () => {
    server.use(
      http.post(EXPORT, () =>
        HttpResponse.json(
          { code: "recent_sign_in_required", detail: "Confirm it is you." },
          { status: 403 }
        )
      )
    );
    exportProofAction.mockResolvedValue({ hasPassword: true, twoStep: false });
    confirmItsYouAction.mockResolvedValue({
      message: "Your sign-in has ended. Sign in again to continue.",
      ok: false,
    });
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    await screen.findByRole("heading", { name: "Confirm it's you" });
    fireEvent.change(screen.getByLabelText("Account password"), {
      target: { value: "example-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your sign-in has ended. Sign in again to continue."
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("delete");
    expect(saved).toEqual([]);
  });
});

describe("ExportForm while the file is made", () => {
  it("locks both buttons, keeps the focus on the pressed one, and sends once", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    server.use(
      http.post(EXPORT, async () => {
        calls += 1;
        await gate;
        return html();
      })
    );
    render(<ExportForm />, onAnnsPage);
    const pressed = screen.getByRole("button", { name: HTML_BUTTON });
    pressed.focus();
    fireEvent.click(pressed);
    const busy = await screen.findByRole("button", {
      name: "Making your file…",
    });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).toHaveFocus();
    const other = screen.getByRole("button", { name: JSON_BUTTON });
    expect(other).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(other);
    fireEvent.click(busy);
    release();
    await screen.findByText(SAVED);
    expect(calls).toBe(1);
  });
});

describe("ExportForm while the identity check is open", () => {
  it("locks both buttons while the check is sent, and sends one file when it passes", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(EXPORT, async ({ request }) => {
        bodies.push(await request.json());
        if (bodies.length === 1) {
          return HttpResponse.json(
            {
              code: "recent_sign_in_required",
              detail: "Confirm it is you to download your data.",
            },
            { status: 403 }
          );
        }
        return json();
      })
    );
    exportProofAction.mockResolvedValue({ hasPassword: true, twoStep: false });
    let answer: (value: { ok: boolean }) => void = () => undefined;
    confirmItsYouAction.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    await screen.findByRole("heading", { name: "Confirm it's you" });
    fireEvent.change(screen.getByLabelText("Account password"), {
      target: { value: "example-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: JSON_BUTTON })).toHaveAttribute(
        "aria-disabled",
        "true"
      )
    );
    expect(screen.getByRole("button", { name: HTML_BUTTON })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    fireEvent.click(screen.getByRole("button", { name: HTML_BUTTON }));
    fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
    answer({ ok: true });
    await screen.findByText(SAVED);
    expect(bodies).toEqual([{ format: "json" }, { format: "json" }]);
    expect(saved).toHaveLength(1);
    expect(screen.getByRole("button", { name: HTML_BUTTON })).toHaveAttribute(
      "aria-disabled",
      "false"
    );
  });

  it("opens both buttons again when the answer is no", async () => {
    server.use(
      http.post(EXPORT, () =>
        HttpResponse.json(
          { code: "recent_sign_in_required", detail: "Confirm it is you." },
          { status: 403 }
        )
      )
    );
    exportProofAction.mockResolvedValue({ hasPassword: true, twoStep: false });
    confirmItsYouAction.mockResolvedValue({
      message: "That password is not right.",
      ok: false,
    });
    render(<ExportForm />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: HTML_BUTTON }));
    await screen.findByRole("heading", { name: "Confirm it's you" });
    fireEvent.change(screen.getByLabelText("Account password"), {
      target: { value: "example-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    await screen.findByText("That password is not right.");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: JSON_BUTTON })).toHaveAttribute(
        "aria-disabled",
        "false"
      )
    );
    expect(saved).toEqual([]);
  });
});

describe("ExportForm names", () => {
  it("gives each button its name for a screen reader", () => {
    render(<ExportForm />, onAnnsPage);
    expect(
      screen.getByRole("button", { name: HTML_BUTTON })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: JSON_BUTTON })
    ).toBeInTheDocument();
  });
});

it("says so and saves nothing when another account is signed in now", async () => {
  const detail = "Nothing was downloaded: another account is signed in now.";
  server.use(
    http.post(EXPORT, () =>
      HttpResponse.json({ code: "account_changed", detail }, { status: 412 })
    )
  );
  render(<ExportForm />, onAnnsPage);
  fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
  expect(await screen.findByRole("alert")).toHaveTextContent(detail);
  expect(saved).toEqual([]);
  expect(reportError).not.toHaveBeenCalled();
});

it("shows no confirmation when another account signs in before it is asked", async () => {
  server.use(
    http.post(EXPORT, () =>
      HttpResponse.json({ code: "recent_sign_in_required" }, { status: 403 })
    )
  );
  exportProofAction.mockResolvedValue({ refused: "Nothing was downloaded." });
  render(<ExportForm />, onAnnsPage);
  fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Nothing was downloaded."
  );
  expect(exportProofAction).toHaveBeenCalledWith(ANN);
  expect(screen.queryByRole("region")).toBeNull();
});

it("names the account of the page when it asks to sign in again", async () => {
  server.use(
    http.post(EXPORT, () =>
      HttpResponse.json(
        { detail: "Sign in again with your authenticator to go on." },
        { status: 403 }
      )
    )
  );
  render(<ExportForm />, onAnnsPage);
  fireEvent.click(screen.getByRole("button", { name: JSON_BUTTON }));
  const button = await screen.findByRole("button", {
    name: "Sign in again with your code",
  });
  const form = button.closest("form");
  expect(new FormData(form ?? undefined).get("account")).toBe(ANN);
});
