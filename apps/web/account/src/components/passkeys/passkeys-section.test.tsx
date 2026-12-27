// @vitest-environment jsdom
import { configureApiClient } from "@barrelsgd/api-client";
import { NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import { onlineManager } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
import { ANN, onAnnsPage } from "@/test/on-page";
import { PasskeysSection } from "./passkeys-section";

vi.mock("@/components/sign-in-again-form", () => ({
  SignInAgainForm: ({
    label,
    returnTo,
  }: {
    label: string;
    returnTo: string;
  }) => (
    <form action="/auth/reauth" method="post">
      <input name="returnTo" type="hidden" value={returnTo} />
      <button type="submit">{label}</button>
    </form>
  ),
}));

const SYNCED = /Synced\. Added 1 Nov 2026\. Last used 1 Dec 2026/u;
const DEVICE = /This device only/u;
const EMAIL_CODE = /You can still sign in with an email code/u;
const BASE = "http://localhost";
const ID = "11111111-1111-4111-8111-111111111111";
const ADD_URL = "http://auth.test/passkeys/new?returnTo=x";
const PASSKEY = {
  id: ID,
  nickname: "Passkey on iPhone",
  authenticator_name: "iCloud Keychain",
  transports: ["internal"],
  backup_eligible: true,
  backup_state: true,
  created_at: "2026-11-01T10:00:00Z",
  last_used_at: "2026-12-01T10:00:00Z",
  disabled: false,
};
const DEVICE_ONLY = {
  ...PASSKEY,
  id: "22222222-2222-4222-8222-222222222222",
  nickname: "Work laptop",
  backup_eligible: false,
};

const server = setupServer();
beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
  configureApiClient({ baseURL: BASE });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

describe("PasskeysSection", () => {
  it("lists each passkey with its kind, dates and labelled actions", () => {
    render(
      <PasskeysSection
        account="ann"
        addUrl={ADD_URL}
        initial={[PASSKEY, DEVICE_ONLY]}
      />
    );

    expect(screen.getByText("Passkey on iPhone")).toBeVisible();
    expect(screen.getByText(SYNCED)).toBeVisible();
    expect(screen.getByText(DEVICE)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Rename passkey Work laptop" })
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Remove passkey Work laptop" })
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Add a passkey" })).toHaveAttribute(
      "href",
      ADD_URL
    );
  });

  it("shows the empty state with the add link", () => {
    render(<PasskeysSection account="ann" addUrl={ADD_URL} initial={[]} />);

    expect(
      screen.getByText("Sign in faster with Face ID or fingerprint.")
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Add a passkey" })).toHaveAttribute(
      "href",
      ADD_URL
    );
  });

  it("renames a passkey and shows the new name", async () => {
    let body: unknown;
    let account: string | null = null;
    server.use(
      http.patch(`${BASE}/api/v1/auth/passkeys/${ID}`, async ({ request }) => {
        account = request.headers.get("x-page-account");
        body = await request.json();
        return HttpResponse.json({ ...PASSKEY, nickname: "Kitchen iPad" });
      })
    );
    render(
      <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />,
      onAnnsPage
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Rename passkey Passkey on iPhone" })
    );
    fireEvent.change(screen.getByLabelText("Passkey name"), {
      target: { value: "Kitchen iPad" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    expect(await screen.findByText("Kitchen iPad")).toBeVisible();
    expect(body).toEqual({ nickname: "Kitchen iPad" });
    expect(account).toBe(ANN);
    expect(screen.getByRole("status")).toHaveTextContent("Renamed");
  });

  it("says so when the rename fails", async () => {
    server.use(
      http.patch(`${BASE}/api/v1/auth/passkeys/${ID}`, () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 })
      )
    );
    render(
      <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Rename passkey Passkey on iPhone" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not be renamed"
    );
  });

  it("removes a passkey after confirming and names the consequence", async () => {
    server.use(
      http.delete(`${BASE}/api/v1/auth/passkeys/${ID}`, () =>
        HttpResponse.json({ message: "Passkey removed" })
      )
    );
    render(
      <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Remove passkey Passkey on iPhone" })
    );
    expect(screen.getByText(EMAIL_CODE)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));

    await waitFor(() =>
      expect(screen.queryByText("Passkey on iPhone")).not.toBeInTheDocument()
    );
    expect(screen.getByRole("status")).toHaveTextContent("Passkey removed");
    expect(
      screen.getByText("Sign in faster with Face ID or fingerprint.")
    ).toBeVisible();
  });

  it("asks for a fresh sign-in, back to Security, when the API wants one", async () => {
    server.use(
      http.delete(`${BASE}/api/v1/auth/passkeys/${ID}`, () =>
        HttpResponse.json(
          { detail: "Sign in again.", code: "recent_sign_in_required" },
          { status: 403 }
        )
      )
    );
    render(
      <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Remove passkey Passkey on iPhone" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));

    const again = await screen.findByRole("button", { name: "Sign in again" });
    expect(again.closest("form")).toHaveAttribute("action", "/auth/reauth");
    expect(
      again
        .closest("form")
        ?.querySelector<HTMLInputElement>("input[name=returnTo]")?.value
    ).toBe("/security");
    expect(screen.getByText("Passkey on iPhone")).toBeVisible();
  });

  it("shows a plain failure when removing fails for another reason", async () => {
    server.use(
      http.delete(`${BASE}/api/v1/auth/passkeys/${ID}`, () =>
        HttpResponse.json({ detail: "last factor" }, { status: 409 })
      )
    );
    render(
      <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Remove passkey Passkey on iPhone" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not be removed"
    );
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
  });

  describe("without signal", () => {
    let sent = 0;

    function setSignal(online: boolean) {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
      onlineManager.setOnline(online);
    }

    beforeEach(() => {
      sent = 0;
      server.use(
        http.get(`${BASE}/round-trip`, () => HttpResponse.json({})),
        http.delete(`${BASE}/api/v1/auth/passkeys/${ID}`, () => {
          sent += 1;
          return new HttpResponse(null, { status: 204 });
        })
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
      onlineManager.setOnline(true);
    });

    function pressRemove() {
      fireEvent.click(
        screen.getByRole("button", { name: "Remove passkey Passkey on iPhone" })
      );
      fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));
    }

    /** A call that started before this one has reached the server by its end. */
    const roundTrip = () => fetch(`${BASE}/round-trip`);

    it("refuses a removal at once and keeps the passkey", async () => {
      setSignal(false);
      render(
        <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />
      );
      pressRemove();
      expect(await screen.findByText(NOT_SENT)).toBeVisible();
      expect(screen.getByText("Passkey on iPhone")).toBeVisible();
    });

    it("does not send the removal when the network returns", async () => {
      setSignal(false);
      render(
        <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />
      );
      pressRemove();
      await roundTrip();
      // A held call would leave now: React Query resumes it on this event.
      setSignal(true);
      await roundTrip();
      await roundTrip();
      expect(sent).toBe(0);
    });

    it("sends a press after a return of the network that no panel heard", async () => {
      const page = render(
        <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />
      );
      const onLine = vi.spyOn(navigator, "onLine", "get");
      onLine.mockReturnValue(false);
      window.dispatchEvent(new Event("offline"));
      page.unmount();
      onLine.mockReturnValue(true);
      window.dispatchEvent(new Event("online"));
      expect(onlineManager.isOnline()).toBe(false);

      render(
        <PasskeysSection account="ann" addUrl={ADD_URL} initial={[PASSKEY]} />
      );
      pressRemove();
      await waitFor(() => expect(sent).toBe(1));
      expect(screen.queryByText(NOT_SENT)).toBeNull();
    });
  });
});
