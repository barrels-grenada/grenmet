import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const action = vi.hoisted(() => ({ recordDissemination: vi.fn() }));
vi.mock("@/app/desk/alerts/[id]/dissemination-actions", () => action);

import { DisseminationForm } from "./dissemination-form";

const ALERT_ID = "11111111-2222-4333-8444-555555555555";
const FORM = { name: "Record who was told" };
const SUBMIT = { name: "Record entry" };
const NOW = { name: "Use time now" };
const MAYBE_SAVED = /may already be recorded.*Check the list/u;
const CHANNEL_CODES = [
  "sms",
  "email",
  "radio",
  "television",
  "social_media",
  "phone",
  "disaster_agency",
  "airport",
  "website",
  "other",
];

const TOWER = {
  channel: "phone",
  name: "Airport tower",
  toldAt: null,
} as const;
const AGENCY = {
  channel: "email",
  name: "Disaster agency",
  toldAt: "2026-12-21T18:30:00Z",
} as const;
const FILLED_IN = /Filled in from the list of offices: Airport tower, Phone/u;

function renderForm(
  offices: Parameters<typeof DisseminationForm>[0]["offices"] = null,
  canManageOffices = false
) {
  return render(
    <DisseminationForm
      alertId={ALERT_ID}
      canManageOffices={canManageOffices}
      offices={offices}
    />
  );
}

function fill({
  channel = "phone",
  time = "2026-12-21T14:30",
  recipient = "",
  note = "",
}: {
  channel?: string;
  time?: string;
  recipient?: string;
  note?: string;
}) {
  fireEvent.change(screen.getByLabelText("Channel"), {
    target: { value: channel },
  });
  fireEvent.change(screen.getByLabelText("Time (Grenada time)"), {
    target: { value: time },
  });
  fireEvent.change(screen.getByLabelText("Who was told (optional)"), {
    target: { value: recipient },
  });
  fireEvent.change(screen.getByLabelText("Note (optional)"), {
    target: { value: note },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  action.recordDissemination.mockResolvedValue({
    data: {},
    ok: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the offices to tell", () => {
  it("fills in the office and its usual channel, says so, and leaves the time to the person", async () => {
    renderForm([TOWER, AGENCY]);
    const time = screen.getByLabelText("Time (Grenada time)");
    const note = screen.getByLabelText("Note (optional)");
    fireEvent.change(time, { target: { value: "2026-12-21T09:00" } });
    fireEvent.change(note, { target: { value: "For another office" } });
    const heard: (string | null)[] = [];
    time.addEventListener("focus", () =>
      heard.push(time.getAttribute("aria-describedby"))
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Fill in Airport tower" })
    );
    expect(screen.getByLabelText("Channel")).toHaveValue("phone");
    expect(screen.getByLabelText("Who was told (optional)")).toHaveValue(
      "Airport tower"
    );
    expect(time).toHaveValue("");
    expect(note).toHaveValue("");
    expect(time).toHaveFocus();
    expect(heard).toEqual([expect.any(String)]);
    expect(time).toHaveAccessibleDescription(FILLED_IN);
    expect(action.recordDissemination).not.toHaveBeenCalled();

    fireEvent.change(time, { target: { value: "2026-12-21T14:30" } });
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() =>
      expect(action.recordDissemination).toHaveBeenCalledWith(ALERT_ID, {
        channel: "phone",
        disseminated_at: "2026-12-21T18:30:00.000Z",
        note: null,
        recipient: "Airport tower",
      })
    );
    await waitFor(() => expect(screen.queryByText(FILLED_IN)).toBeNull());
  });

  it("stops saying that a value came from the list once it is changed", () => {
    renderForm([TOWER]);
    fireEvent.click(
      screen.getByRole("button", { name: "Fill in Airport tower" })
    );
    fireEvent.change(screen.getByLabelText("Channel"), {
      target: { value: "email" },
    });
    expect(screen.queryByText(FILLED_IN)).toBeNull();
  });

  it("has no button for an office that is recorded", () => {
    renderForm([AGENCY]);
    expect(
      screen.getByText("Offices to tell: 1 of 1 recorded")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Fill in Disaster agency" })
    ).toBeNull();
  });

  it("says that an empty list cannot show who is left, and links to it only for those who keep it", () => {
    const { unmount } = renderForm([]);
    expect(
      screen.getByText("cannot show who is left", { exact: false })
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    unmount();
    renderForm([], true);
    expect(
      screen.getByRole("link", { name: "Change the list of offices" })
    ).toHaveAttribute("href", "/desk/settings/offices");
  });
});

describe("DisseminationForm", () => {
  it("is a form named 'Record who was told' with labelled controls, a Use time now button and a Record entry button", () => {
    renderForm();
    expect(screen.getByRole("form", FORM)).toBeInTheDocument();
    const channel = screen.getByLabelText("Channel");
    expect(channel.tagName).toBe("SELECT");
    const options = Array.from((channel as HTMLSelectElement).options);
    expect(options[0]).toHaveTextContent("Choose a channel");
    expect(options[0]?.value).toBe("");
    expect(options.map((o) => o.value).slice(1)).toEqual(
      expect.arrayContaining(CHANNEL_CODES)
    );
    expect(options.length).toBe(CHANNEL_CODES.length + 1);
    expect(screen.getByLabelText("Time (Grenada time)")).toHaveAttribute(
      "type",
      "datetime-local"
    );
    expect(
      screen.getByLabelText("Who was told (optional)")
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Note (optional)")).toBeInTheDocument();
    expect(screen.getByRole("button", NOW)).toBeInTheDocument();
    expect(screen.getByRole("button", SUBMIT)).toBeInTheDocument();
  });

  it("sends the typed Grenada time as UTC, and sends a blank recipient and note as null", async () => {
    renderForm();
    fill({ recipient: "   ", note: "" });
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() =>
      expect(action.recordDissemination).toHaveBeenCalledWith(ALERT_ID, {
        channel: "phone",
        disseminated_at: "2026-12-21T18:30:00.000Z",
        note: null,
        recipient: null,
      })
    );
  });

  it("trims the surrounding spaces from the recipient and the note", async () => {
    renderForm();
    fill({
      recipient: "  Duty officer, airport tower  ",
      note: "  Confirmed by radio  ",
    });
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() =>
      expect(action.recordDissemination).toHaveBeenCalledWith(
        ALERT_ID,
        expect.objectContaining({
          note: "Confirmed by radio",
          recipient: "Duty officer, airport tower",
        })
      )
    );
  });

  it("Use time now fills the current Grenada time", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T18:30:00Z"));
    renderForm();
    fireEvent.click(screen.getByRole("button", NOW));
    expect(screen.getByLabelText("Time (Grenada time)")).toHaveValue(
      "2026-12-21T14:30"
    );
  });

  it("disables the button while saving, so a double click sends once", async () => {
    let finish: (value: unknown) => void = () => undefined;
    action.recordDissemination.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    renderForm();
    fill({});
    const submit = screen.getByRole("button", SUBMIT);
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(screen.getByRole("button", SUBMIT)).toBeDisabled();
    expect(action.recordDissemination).toHaveBeenCalledTimes(1);
    finish({ data: {}, ok: true });
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("keeps what was typed and shows a failed save in an alert", async () => {
    action.recordDissemination.mockResolvedValue({
      error: {
        items: [],
        kind: "validation",
        status: 422,
        title: "That entry could not be saved.",
      },
      ok: false,
    });
    renderForm();
    fill({ note: "Told the tower" });
    fireEvent.click(screen.getByRole("button", SUBMIT));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That entry could not be saved."
    );
    expect(screen.getByLabelText("Channel")).toHaveValue("phone");
    expect(screen.getByLabelText("Note (optional)")).toHaveValue(
      "Told the tower"
    );
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("clears the form, says Recorded. in a status, and refreshes the page after a successful save", async () => {
    renderForm();
    fill({ note: "Told the tower" });
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Recorded.")
    );
    expect(screen.getByLabelText("Channel")).toHaveValue("");
    expect(screen.getByLabelText("Note (optional)")).toHaveValue("");
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("announces the save in a status region that is on the page before the save", () => {
    renderForm();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  // The log cannot be corrected, so a repeat after a timeout stays for good.
  it("warns against a repeat and keeps what was typed when the service did not answer", async () => {
    action.recordDissemination.mockResolvedValue({
      error: {
        items: [],
        kind: "unavailable",
        status: null,
        title: "No answer.",
      },
      ok: false,
    });
    renderForm();
    fill({ note: "Told the tower" });
    fireEvent.click(screen.getByRole("button", SUBMIT));
    expect(await screen.findByRole("alert")).toHaveTextContent(MAYBE_SAVED);
    expect(
      screen.getByRole("link", { name: "Check the list in a new tab" })
    ).toHaveAttribute("href", `/desk/alerts/${ALERT_ID}`);
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Note (optional)")).toHaveValue(
      "Told the tower"
    );
  });

  it("keeps what was typed when the connection drops during a save", async () => {
    action.recordDissemination.mockRejectedValue(
      new TypeError("Failed to fetch")
    );
    renderForm();
    fill({ note: "Told the tower" });
    fireEvent.click(screen.getByRole("button", SUBMIT));
    expect(await screen.findByRole("alert")).toHaveTextContent(MAYBE_SAVED);
    expect(screen.getByLabelText("Note (optional)")).toHaveValue(
      "Told the tower"
    );
  });

  // A disabled fieldset drops focus to the page body in a browser, so a
  // keyboard user would start again from the top of the page.
  it("puts keyboard focus on Channel after a save and back on Record entry after a failed one", async () => {
    renderForm();
    fill({});
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() => expect(screen.getByLabelText("Channel")).toHaveFocus());
    expect(screen.getByLabelText("Channel")).toBeEnabled();

    action.recordDissemination.mockResolvedValue({
      error: { items: [], kind: "state", status: 409, title: "Not saved." },
      ok: false,
    });
    fill({});
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await screen.findByRole("alert");
    await waitFor(() =>
      expect(screen.getByRole("button", SUBMIT)).toHaveFocus()
    );
  });
});
