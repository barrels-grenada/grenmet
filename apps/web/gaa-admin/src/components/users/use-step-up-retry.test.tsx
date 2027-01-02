import { configureApiClient } from "@barrelsgd/api-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { StrictMode, useRef } from "react";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { startPasskeyStepUpAction } from "@/app/passkey-step-up-actions";
import { reportError } from "@/lib/report-error";
import { OneChangeAtATime, useOneChange } from "./one-change";
import {
  STEP_UP_CANCELLED_MESSAGE,
  STEP_UP_NOT_MADE_MESSAGE,
} from "./superuser-action-error";
import { useStepUpRetry } from "./use-step-up-retry";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

function Host({
  retry = () => undefined,
  ...options
}: {
  notMade?: string;
  onCancel?: () => void;
  retry?: () => unknown;
}) {
  const section = useRef<HTMLElement>(null);
  const { ask, prompt } = useStepUpRetry(section);
  return (
    <section aria-label="Change" ref={section} tabIndex={-1}>
      <button onClick={() => ask(retry, options)} type="button">
        Save
      </button>
      <button type="button">Elsewhere</button>
      {prompt}
    </section>
  );
}

function AskAgain({ delayed, run }: { delayed: boolean; run: () => void }) {
  const { ask, prompt } = useStepUpRetry(useRef(null));
  function retry() {
    if (delayed) setTimeout(() => ask(run), 0);
    else ask(run);
  }
  return (
    <>
      <button onClick={() => ask(retry)} type="button">
        Save
      </button>
      {prompt}
    </>
  );
}

function Locked() {
  return <p>{useOneChange().locked ? "locked" : "free"}</p>;
}

const server = setupServer();
beforeAll(() => {
  configureApiClient({ baseURL: "http://localhost" });
  server.listen({ onUnhandledRequest: "error" });
});
afterAll(() => server.close());
afterEach(() => {
  cleanup();
  server.resetHandlers();
  refresh.mockClear();
  vi.mocked(toast.info).mockClear();
});

describe("useStepUpRetry prompt", () => {
  it("puts the keyboard in the code field, and back near the change afterwards", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByLabelText("Authenticator code")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(screen.getByRole("region", { name: "Change" })).toHaveFocus();
  });

  it("returns focus to the button that opened the code prompt on cancel", () => {
    render(<Host />);
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    expect(screen.getByLabelText("Authenticator code")).toHaveFocus();
    const cancel = screen.getByRole("button", { name: "Cancel this change" });
    cancel.focus();
    fireEvent.click(cancel);
    expect(save).toHaveFocus();
  });

  it("leaves the keyboard where the person has moved it meanwhile", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(elsewhere).toHaveFocus();
  });

  it.each([false, true])(
    "asks for a new code after another refusal and runs once (delayed: %s)",
    async (delayed) => {
      const run = vi.fn();
      const codes: unknown[] = [];
      server.use(
        http.post(
          "http://localhost/api/v1/auth/sessions/me/step-up",
          async ({ request }) => {
            codes.push(await request.json());
            return HttpResponse.json({
              step_up_verified_at: "2026-12-22T10:00:00Z",
            });
          }
        )
      );
      render(<AskAgain delayed={delayed} run={run} />);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      const first = screen.getByLabelText("Authenticator code");
      fireEvent.change(first, { target: { value: "123456" } });
      fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
      await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      await waitFor(() =>
        expect(screen.getByLabelText("Authenticator code")).toHaveValue("")
      );
      expect(run).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText("Authenticator code"), {
        target: { value: "654321" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
      await waitFor(() => expect(run).toHaveBeenCalledOnce());
      expect(codes).toEqual([{ code: "123456" }, { code: "654321" }]);
      expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    }
  );

  it.each([
    [
      "throws at once",
      () => {
        throw new RangeError("Invalid time value");
      },
    ],
    ["is refused", () => Promise.reject(new Error("offline"))],
  ])(
    "gives the lock of the dialog back when the change %s after the code",
    async (_, retry) => {
      vi.mocked(reportError).mockClear();
      server.use(
        http.post("http://localhost/api/v1/auth/sessions/me/step-up", () =>
          HttpResponse.json({ step_up_verified_at: "2026-12-22T10:00:00Z" })
        )
      );
      render(
        <OneChangeAtATime>
          <Host retry={retry} />
          <Locked />
        </OneChangeAtATime>
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(screen.getByText("locked")).toBeVisible();
      fireEvent.change(screen.getByLabelText("Authenticator code"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
      await waitFor(() => expect(reportError).toHaveBeenCalledOnce());
      expect(await screen.findByText("free")).toBeVisible();
      expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    }
  );

  it("asks the passkey for the access action, never the pay one", async () => {
    vi.mocked(startPasskeyStepUpAction).mockResolvedValue({
      outcome: "unavailable",
    });
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    await waitFor(() =>
      expect(startPasskeyStepUpAction).toHaveBeenCalledWith("other_admin")
    );
    expect(startPasskeyStepUpAction).not.toHaveBeenCalledWith("view_pay");
  });

  it("asks in React's strict mode too, where a screen is mounted twice", () => {
    render(
      <StrictMode>
        <Host />
      </StrictMode>
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByLabelText("Authenticator code")).toBeVisible();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("says that nothing was made when its screen was closed before the refusal", () => {
    let late: ReturnType<typeof useStepUpRetry> | undefined;
    const retry = vi.fn();
    function Late() {
      late = useStepUpRetry(useRef(null));
      return late.prompt;
    }
    const { unmount } = render(<Late />);
    expect(late?.isGone()).toBe(false);
    unmount();
    expect(late?.isGone()).toBe(true);
    late?.ask(retry);
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      STEP_UP_NOT_MADE_MESSAGE
    );
    expect(retry).not.toHaveBeenCalled();
  });

  it.each([
    [{}, STEP_UP_NOT_MADE_MESSAGE],
    [{ notMade: "Not for A." }, "Not for A."],
  ])(
    "says once that a waiting change was not made when its screen goes away (%o)",
    (options, words) => {
      const retry = vi.fn();
      const onCancel = vi.fn();
      const { unmount } = render(
        <Host {...options} onCancel={onCancel} retry={retry} />
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(toast.info).not.toHaveBeenCalled();
      unmount();
      expect(toast.info).toHaveBeenCalledExactlyOnceWith(words);
      // Leaving is a cancel, with all that belongs to one.
      expect(onCancel).toHaveBeenCalledOnce();
      expect(retry).not.toHaveBeenCalled();
    }
  );

  it("says nothing when its screen goes away after the change was cancelled or made", async () => {
    server.use(
      http.post("http://localhost/api/v1/auth/sessions/me/step-up", () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-23T10:00:00Z" })
      )
    );
    const retry = vi.fn();
    const { unmount } = render(<Host retry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    vi.mocked(toast.info).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.change(screen.getByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await waitFor(() => expect(retry).toHaveBeenCalledOnce());
    unmount();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("closes on cancel, says so, and never runs the change", () => {
    const retry = vi.fn();
    const onCancel = vi.fn();
    render(<Host onCancel={onCancel} retry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      STEP_UP_CANCELLED_MESSAGE
    );
    expect(retry).not.toHaveBeenCalled();
  });

  it.each([
    [
      "cancelled",
      () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Cancel this change" })
        ),
    ],
    ["closed with its screen", () => cleanup()],
  ])(
    "never runs a change %s while its code is still being checked",
    async (_how, end) => {
      const retry = vi.fn();
      const checking = vi.fn();
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.post(
          "http://localhost/api/v1/auth/sessions/me/step-up",
          async () => {
            checking();
            await held;
            return HttpResponse.json({
              step_up_verified_at: "2026-12-21T10:00:00Z",
            });
          }
        )
      );
      render(<Host retry={retry} />);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      fireEvent.change(screen.getByLabelText("Authenticator code"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
      await waitFor(() => expect(checking).toHaveBeenCalledOnce());
      end();
      answer();
      // The form refreshes the page after a good code, so by then the answer is in.
      await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      expect(retry).not.toHaveBeenCalled();
    }
  );
});
