import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_REQUIRED } from "@/data/action-result";
import { admitTicket } from "@/data/actions";
import type { DoorManifest } from "@/domain/types";
import { goToSignIn } from "@/lib/navigation";
import { DoorConsole } from "./door-console";

const refresh = vi.fn();
const ADMITTED_TEXT = /Ben Tester · Free/u;
const SCAN_BUTTON = /Scan with camera/u;
const NO_ANSWER = /No answer arrived/u;
const COUNTED_BEFORE = /already counted at 6:40/u;

vi.mock("@/data/actions", () => ({ admitTicket: vi.fn() }));
vi.mock("@/lib/navigation", () => ({ goToSignIn: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dash/events/evt/door",
  useRouter: () => ({ push: vi.fn(), refresh }),
}));

const manifest: DoorManifest = {
  listingId: "evt",
  title: "Free Night",
  startsAt: "2026-10-30T22:00:00Z",
  generatedAt: "2026-10-30T20:00:00Z",
  issued: 2,
  admitted: 1,
  waiting: 1,
  cancelled: 0,
  rows: [
    {
      ticketId: "t1",
      code: "AAAAA-BBBBB",
      holderName: "Ana Tester",
      tierName: "Free",
      admittedAt: "2026-10-30T22:30:00Z",
    },
    {
      ticketId: "t2",
      code: "CCCCC-DDDDD",
      holderName: "Ben Tester",
      tierName: "Free",
      admittedAt: null,
    },
  ],
};

describe("DoorConsole camera", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("admits a camera read through the same action and shows the result", async () => {
    const token = "BT1.CCCCCDDDDD.abcdEFGH12345678";
    vi.stubGlobal(
      "BarcodeDetector",
      class {
        detect = vi.fn().mockResolvedValue([{ rawValue: token }]);
      }
    );
    Object.defineProperty(window, "isSecureContext", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: vi
          .fn()
          .mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }),
      },
      configurable: true,
    });
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
    vi.mocked(admitTicket).mockResolvedValue({
      ok: true,
      data: {
        code: "CCCCC-DDDDD",
        tierName: "Free",
        holderName: "Ben Tester",
        admittedAt: "2026-10-30T22:40:00Z",
        admittedByName: "Door Staff",
        repeat: false,
      },
    });
    render(<DoorConsole listingId="evt" manifest={manifest} />);
    fireEvent.click(await screen.findByRole("button", { name: SCAN_BUTTON }));
    expect(await screen.findByText(ADMITTED_TEXT)).toBeInTheDocument();
    expect(admitTicket).toHaveBeenCalledWith("evt", token, expect.any(String));
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
});

describe("DoorConsole", () => {
  it("shows live counts and the door list", () => {
    render(<DoorConsole listingId="evt" manifest={manifest} />);
    expect(screen.getByText("Admitted")).toBeInTheDocument();
    expect(screen.getByText("Still to come")).toBeInTheDocument();
    expect(screen.getByText("Ana Tester")).toBeInTheDocument();
    expect(screen.getByText("Ben Tester")).toBeInTheDocument();
  });

  it("admits the code a keyboard scanner types, then clears the field", async () => {
    vi.mocked(admitTicket).mockResolvedValue({
      ok: true,
      data: {
        code: "CCCCC-DDDDD",
        tierName: "Free",
        holderName: "Ben Tester",
        admittedAt: "2026-10-30T22:40:00Z",
        admittedByName: "Door Staff",
        repeat: false,
      },
    });
    render(<DoorConsole listingId="evt" manifest={manifest} />);
    const field = screen.getByLabelText("Scan or enter a ticket code");
    fireEvent.change(field, { target: { value: "ccccc-ddddd" } });
    fireEvent.submit(field);

    expect(await screen.findByText(ADMITTED_TEXT)).toBeInTheDocument();
    expect(admitTicket).toHaveBeenCalledWith(
      "evt",
      "ccccc-ddddd",
      expect.any(String)
    );
    expect(field).toHaveValue("");
    expect(refresh).toHaveBeenCalled();
  });

  it("shows the duplicate message from the API", async () => {
    vi.mocked(admitTicket).mockResolvedValue({
      ok: false,
      error: "Already admitted at 18:30 by Door Staff",
    });
    render(<DoorConsole listingId="evt" manifest={manifest} />);
    const field = screen.getByLabelText("Scan or enter a ticket code");
    fireEvent.change(field, { target: { value: "AAAAA-BBBBB" } });
    fireEvent.submit(field);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Already admitted at 18:30 by Door Staff"
    );
  });

  describe("when the answer is lost", () => {
    const admission = {
      code: "CCCCC-DDDDD",
      tierName: "Free",
      holderName: "Ben Tester",
      admittedAt: "2026-10-30T22:40:00Z",
      admittedByName: "Door Staff",
      repeat: false,
    };

    beforeEach(() => {
      vi.mocked(admitTicket).mockReset();
    });

    function enter(code: string) {
      const field = screen.getByLabelText("Scan or enter a ticket code");
      fireEvent.change(field, { target: { value: code } });
      fireEvent.submit(field);
      return field;
    }

    function keysSent() {
      return vi.mocked(admitTicket).mock.calls.map(([, , key]) => key);
    }

    it("re-enables and shows an error, and keeps the typed code", async () => {
      vi.mocked(admitTicket).mockRejectedValue(new TypeError("Failed"));
      render(<DoorConsole listingId="evt" manifest={manifest} />);
      const field = enter("CCCCC-DDDDD");

      expect(await screen.findByRole("alert")).toHaveTextContent(NO_ANSWER);
      expect(field).toHaveValue("CCCCC-DDDDD");
      for (const button of screen.getAllByRole("button", { name: "Admit" })) {
        expect(button).toBeEnabled();
      }
    });

    it("sends the same key again for the same ticket, then a new one", async () => {
      vi.mocked(admitTicket)
        .mockRejectedValueOnce(new TypeError("Failed"))
        .mockResolvedValueOnce({
          ok: true,
          data: { ...admission, repeat: true },
        })
        .mockResolvedValueOnce({
          ok: false,
          error: "Already admitted at 18:40 by Door Staff",
        });
      render(<DoorConsole listingId="evt" manifest={manifest} />);
      const field = enter("CCCCC-DDDDD");
      await screen.findByRole("alert");

      // The first try had landed: the same key gets that answer, not a refusal.
      fireEvent.submit(field);
      expect(await screen.findByRole("status")).toHaveTextContent(
        COUNTED_BEFORE
      );
      // Once it is confirmed, a copy of the ticket is a new scan.
      enter("CCCCC-DDDDD");
      await screen.findByRole("alert");

      const [first, retry, copy] = keysSent();
      expect(retry).toBe(first);
      expect(copy).not.toBe(first);
    });

    it("uses another key for another ticket", async () => {
      vi.mocked(admitTicket)
        .mockRejectedValueOnce(new TypeError("Failed"))
        .mockResolvedValueOnce({ ok: true, data: admission });
      render(<DoorConsole listingId="evt" manifest={manifest} />);
      enter("EEEEE-FFFFF");
      await screen.findByRole("alert");
      enter("CCCCC-DDDDD");
      await screen.findByRole("status");

      const [lost, next] = keysSent();
      expect(next).not.toBe(lost);
    });
  });

  it("sends signed-out door staff to sign in", async () => {
    vi.mocked(admitTicket).mockResolvedValue({
      ok: false,
      error: SIGN_IN_REQUIRED,
    });
    render(<DoorConsole listingId="evt" manifest={manifest} />);
    const field = screen.getByLabelText("Scan or enter a ticket code");
    fireEvent.change(field, { target: { value: "CCCCC-DDDDD" } });
    fireEvent.submit(field);

    await waitFor(() =>
      expect(goToSignIn).toHaveBeenCalledWith("/dash/events/evt/door")
    );
    expect(screen.queryByText(SIGN_IN_REQUIRED)).toBeNull();
  });

  it("finds a ticket by name for manual lookup", () => {
    render(<DoorConsole listingId="evt" manifest={manifest} />);
    fireEvent.change(screen.getByLabelText("Find by name or code"), {
      target: { value: "ben" },
    });
    expect(screen.queryByText("Ana Tester")).toBeNull();
    expect(screen.getByText("Ben Tester")).toBeInTheDocument();
  });
});
