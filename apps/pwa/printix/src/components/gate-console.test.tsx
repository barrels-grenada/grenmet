// @vitest-environment jsdom
import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GateConsole } from "@/components/gate-console";
import { INSTALL_APP_ID } from "@/lib/install-id";
import type { ScanAnswer } from "@/lib/scan-api";
import { submitScan } from "@/lib/scan-api";
import { API_ORIGIN, OFFLINE_LIST, SECRET, SUMMARY } from "@/test/fixtures";

vi.mock("@/lib/scan-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scan-api")>();
  return {
    ...actual,
    readOfflineList: vi.fn(),
    readSummary: vi.fn(),
    sendOfflineAdmissions: vi.fn(),
    submitScan: vi.fn(),
  };
});

import { takeInstallPrompt } from "@barrelsgd/pwa-kit/lib/install-prompt";
import {
  installStateKey,
  markInstallValue,
} from "@barrelsgd/pwa-kit/lib/install-state";
import Dexie from "dexie";
import {
  readOfflineList,
  readSummary,
  sendOfflineAdmissions,
} from "@/lib/scan-api";

const ADMITTED_NAME = /admitted/iu;
const NOT_KEPT_TEXT = /could not keep the pairing/u;
const LIST_FROM = /^Ticket list from /u;
const NOT_AVAILABLE_TEXT = /Offline checking is not available for this event/u;
const submitMock = vi.mocked(submitScan);
const readMock = vi.mocked(readSummary);
const connection = { origin: API_ORIGIN, secret: SECRET };

function answerWith(answer: ScanAnswer) {
  submitMock.mockResolvedValueOnce(answer);
}

function renderConsole() {
  return render(
    <GateConsole
      connection={connection}
      onPairingProblem={vi.fn()}
      onUnpair={vi.fn()}
      storageSaved
    />
  );
}

/** Types a number through the sheet and presses Check ticket. */
function checkTyped(value: string) {
  fireEvent.click(screen.getByRole("button", { name: "Type a number" }));
  const field = screen.getByLabelText("Printed number");
  fireEvent.change(field, { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Check ticket" }));
}

/**
 * The open sheet, or null. jsdom never finishes the closing animation, so a
 * closed sheet can stay in the page (and keep the rest hidden from roles).
 */
function openSheet(): HTMLElement | null {
  const sheet = screen.queryByRole("dialog");
  return sheet?.getAttribute("data-state") === "open" ? sheet : null;
}

function tapTypeANumber() {
  fireEvent.click(
    screen.getByRole("button", { name: "Type a number", hidden: true })
  );
}

const listMock = vi.mocked(readOfflineList);
const sendMock = vi.mocked(sendOfflineAdmissions);

beforeEach(async () => {
  // The install tests below mark this browser; start each test clean.
  localStorage.clear();
  await Dexie.delete("printix-offline");
  submitMock.mockReset();
  readMock.mockReset();
  readMock.mockResolvedValue({ kind: "summary", summary: SUMMARY });
  listMock.mockReset();
  listMock.mockResolvedValue({ kind: "list", list: OFFLINE_LIST });
  sendMock.mockReset();
});

afterEach(() => {
  cleanup();
  // A browser install prompt left waiting by one test must not reach the next.
  takeInstallPrompt();
  vi.restoreAllMocks();
});

describe("live count", () => {
  it("shows tickets in against tickets issued, and the event's name", async () => {
    renderConsole();
    expect(
      await screen.findByRole("heading", { name: SUMMARY.event.name })
    ).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", {
      name: "Tickets in against tickets issued",
    });
    expect(bar).toHaveAttribute("aria-valuenow", "120");
    expect(bar).toHaveAttribute("aria-valuemax", "400");
    expect(screen.getByText("Not yet in: 278")).toBeInTheDocument();
  });
});

describe("checking a ticket", () => {
  it("admits a ticket with a green screen that clears itself", async () => {
    answerWith({
      kind: "checked",
      result: { outcome: "admitted", printed_number: "042" },
    });
    renderConsole();
    checkTyped("042");

    expect(
      await screen.findByRole("heading", { name: "Admitted" })
    ).toBeInTheDocument();
    expect(submitMock).toHaveBeenCalledWith(connection, "042");
    await waitFor(
      () =>
        expect(screen.queryByRole("heading", { name: "Admitted" })).toBeNull(),
      { timeout: 3000 }
    );
  });

  it("refuses a second admission and keeps the screen until Scan next is tapped", async () => {
    answerWith({
      kind: "checked",
      result: {
        outcome: "already_admitted",
        admitted_at: "2026-12-26T19:42:00Z",
        admitted_gate: "Main gate",
      },
    });
    renderConsole();
    checkTyped("042");

    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByRole("heading", { name: "Already admitted" })
    ).toBeInTheDocument();
    expect(alert).toHaveTextContent("through Main gate");
    // It does not clear itself: wait past the admitted timeout and check.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(
      screen.getByRole("heading", { name: "Already admitted" })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Scan next" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Already admitted" })
      ).toBeNull()
    );
  });

  it("says no signal in words and never shows a yes", async () => {
    answerWith({ kind: "no-signal" });
    renderConsole();
    checkTyped("042");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No signal: cannot check tickets");
    expect(screen.queryByRole("status", { name: ADMITTED_NAME })).toBeNull();
  });

  it("asks for a number before it checks an empty entry", async () => {
    renderConsole();
    fireEvent.click(screen.getByRole("button", { name: "Type a number" }));
    fireEvent.click(screen.getByRole("button", { name: "Check ticket" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Type the printed number first."
    );
    expect(submitMock).not.toHaveBeenCalled();
  });

  it("puts focus on Scan next, not on the button behind the result", async () => {
    answerWith({ kind: "no-signal" });
    renderConsole();
    // A real tap or key press focuses the button first; fireEvent does not.
    screen.getByRole("button", { name: "Type a number" }).focus();
    checkTyped("042");
    const next = await screen.findByRole("button", { name: "Scan next" });
    // The closing sheet hands focus back on a timer; let it run.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Type a number" })
    );
  });

  it("does not bring the sheet back after a result that arrived while it was open", async () => {
    let resolveAnswer: (answer: ScanAnswer) => void = () => undefined;
    submitMock.mockReturnValueOnce(
      new Promise<ScanAnswer>((resolve) => {
        resolveAnswer = resolve;
      })
    );
    renderConsole();
    checkTyped("042");
    // Reopen the sheet while the first check is still pending.
    tapTypeANumber();
    expect(openSheet()).not.toBeNull();

    resolveAnswer({ kind: "no-signal" });
    fireEvent.click(await screen.findByRole("button", { name: "Scan next" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the sheet empty again after Cancel", async () => {
    renderConsole();
    fireEvent.click(screen.getByRole("button", { name: "Type a number" }));
    fireEvent.change(screen.getByLabelText("Printed number"), {
      target: { value: "042" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(openSheet()).toBeNull());

    tapTypeANumber();
    expect(openSheet()).not.toBeNull();
    expect(screen.getByLabelText("Printed number")).toHaveValue("");
    expect(submitMock).not.toHaveBeenCalled();
  });

  it("unpairs only after a second confirmation, and says when the pairing was not kept", async () => {
    const onUnpair = vi.fn();
    render(
      <GateConsole
        connection={connection}
        onPairingProblem={vi.fn()}
        onUnpair={onUnpair}
        storageSaved={false}
      />
    );
    expect(screen.getByText(NOT_KEPT_TEXT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Unpair this phone" }));
    expect(onUnpair).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Unpair this phone" }));
    await waitFor(() => expect(onUnpair).toHaveBeenCalledTimes(1));
  });
});

describe("install hint", () => {
  // The scanning screen works a live gate: nothing may appear on it or move
  // its controls. The scanner's install offer lives on the pairing screen only
  // (pairing-screens.test.tsx).
  const INSTALL_CARD = { name: "Install the scanner", hidden: true };
  const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";

  const IPAD =
    "Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";

  /** Chrome offers its install prompt, as it does on Android and desktop. */
  function onAndroidWithInstallReady() {
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), {
          prompt: vi.fn(async () => undefined),
        })
      );
    });
  }

  function onIphone() {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
  }

  function onIpad() {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPAD);
  }

  function noInstallCard() {
    expect(screen.queryByRole("region", INSTALL_CARD)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Install", hidden: true })
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Not now", hidden: true })
    ).toBeNull();
  }

  it.each([
    [
      "Android, with the browser's install prompt ready",
      onAndroidWithInstallReady,
    ],
    ["iPhone", onIphone],
    ["iPad", onIpad],
  ])(
    "shows no install card at the gate on %s, before, during or after an admitted ticket",
    async (_name, platform) => {
      platform();
      answerWith({
        kind: "checked",
        result: { outcome: "admitted", printed_number: "042" },
      });
      renderConsole();
      await screen.findByRole("heading", { name: SUMMARY.event.name });
      noInstallCard();

      checkTyped("042");
      await screen.findByRole("heading", { name: "Admitted" });
      // While the verdict is open.
      noInstallCard();

      await waitFor(
        () =>
          expect(
            screen.queryByRole("heading", { name: "Admitted" })
          ).toBeNull(),
        { timeout: 3000 }
      );
      noInstallCard();
      // Admitting a ticket leaves the install hint's record alone.
      expect(localStorage.getItem(installStateKey(INSTALL_APP_ID))).toBeNull();
    }
  );

  it.each([
    [
      "Android, with the browser's install prompt ready",
      onAndroidWithInstallReady,
    ],
    ["iPhone", onIphone],
    ["iPad", onIpad],
  ])(
    "shows no install card at the gate on %s, even in a browser already marked for the hint",
    async (_name, platform) => {
      markInstallValue(INSTALL_APP_ID);
      platform();
      renderConsole();
      await screen.findByRole("heading", { name: SUMMARY.event.name });
      noInstallCard();
    }
  );
});

describe("offline", () => {
  it("shows the signal and the age of the saved ticket list", async () => {
    renderConsole();
    expect(await screen.findByText(LIST_FROM)).toBeInTheDocument();
    expect(screen.getByText("Online")).toBeInTheDocument();
  });

  it("does not check a typed number from the saved list with no signal", async () => {
    answerWith({ kind: "no-signal" });
    renderConsole();
    await screen.findByText(LIST_FROM);
    checkTyped("101");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No signal: typed numbers cannot be checked"
    );
    expect(await screen.findByText("Offline")).toBeInTheDocument();
  });

  it("says so when the server refuses offline mode for the event", async () => {
    listMock.mockResolvedValue({ kind: "offline-unavailable" });
    renderConsole();
    expect(await screen.findByText(NOT_AVAILABLE_TEXT)).toBeInTheDocument();
  });

  it("keeps the plain no-signal answer when no list has been saved", async () => {
    listMock.mockResolvedValue({ kind: "no-signal" });
    answerWith({ kind: "no-signal" });
    renderConsole();
    checkTyped("101");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No signal: cannot check tickets"
    );
  });
});
