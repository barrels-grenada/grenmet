import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const action = vi.hoisted(() => ({ recordPostEventReview: vi.fn() }));
vi.mock("@/app/desk/alerts/[id]/post-event-review-actions", () => action);

import { openDeskFor } from "@/lib/desk/page-account";
import { STAFF_ID } from "@/test/desk-gate.fixture";
import { PostEventReviewForm } from "./post-event-review-form";

openDeskFor(STAFF_ID);

const ALERT_ID = "11111111-2222-4333-8444-555555555555";
const FORM = { name: "Add a review note" };
const SUBMIT = { name: "Add review note" };
const NOTE = "Review note";
const MAYBE_SAVED = /may already be saved.*Check the notes/u;

function renderForm() {
  return render(<PostEventReviewForm alertId={ALERT_ID} />);
}

function type(text: string) {
  fireEvent.change(screen.getByLabelText(NOTE), { target: { value: text } });
}

beforeEach(() => {
  vi.clearAllMocks();
  action.recordPostEventReview.mockResolvedValue({
    data: {},
    ok: true,
  });
});

describe("PostEventReviewForm", () => {
  it("is a form named 'Add a review note' with a labelled note box of up to 4000 characters and an 'Add review note' button", () => {
    renderForm();
    expect(screen.getByRole("form", FORM)).toBeInTheDocument();
    const note = screen.getByLabelText(NOTE);
    expect(note.tagName).toBe("TEXTAREA");
    expect(note).toHaveAttribute("maxlength", "4000");
    expect(note).toBeRequired();
    expect(screen.getByRole("button", SUBMIT)).toBeInTheDocument();
  });

  it("sends the trimmed note once, for this alert", async () => {
    renderForm();
    type("  Rain gauges passed the warning level twice.  ");
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() =>
      expect(action.recordPostEventReview).toHaveBeenCalledWith(
        ALERT_ID,
        {
          body: "Rain gauges passed the warning level twice.",
        },
        STAFF_ID
      )
    );
    expect(action.recordPostEventReview).toHaveBeenCalledTimes(1);
  });

  it("shows 'Write the note first.' and sends nothing when the note is only spaces", async () => {
    renderForm();
    type("   ");
    fireEvent.click(screen.getByRole("button", SUBMIT));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Write the note first."
    );
    expect(action.recordPostEventReview).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("disables the button while saving, so a double click sends once", async () => {
    let finish: (value: unknown) => void = () => undefined;
    action.recordPostEventReview.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    renderForm();
    type("Rain gauges passed the warning level twice.");
    const submit = screen.getByRole("button", SUBMIT);
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(screen.getByRole("button", SUBMIT)).toBeDisabled();
    expect(action.recordPostEventReview).toHaveBeenCalledTimes(1);
    finish({ data: {}, ok: true });
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("keeps the typed note and shows a failed save in an alert, without refreshing", async () => {
    action.recordPostEventReview.mockResolvedValue({
      error: {
        items: [],
        kind: "state",
        status: 409,
        title: "The review note could not be saved.",
      },
      ok: false,
    });
    renderForm();
    type("Parish office to send the flood log.");
    fireEvent.click(screen.getByRole("button", SUBMIT));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The review note could not be saved."
    );
    expect(screen.getByLabelText(NOTE)).toHaveValue(
      "Parish office to send the flood log."
    );
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("clears the note, says 'Review note added.' in a status, and refreshes the page once after a save", async () => {
    renderForm();
    type("Parish office to send the flood log.");
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Review note added.")
    );
    expect(screen.getByLabelText(NOTE)).toHaveValue("");
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("announces the save in a status region that is on the page before the save", () => {
    renderForm();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  // A note cannot be removed, so a repeat after a lost answer stays for good.
  it("warns against a repeat and keeps the note when the service did not answer or the connection dropped", async () => {
    action.recordPostEventReview.mockResolvedValueOnce({
      error: { items: [], kind: "unavailable", status: null, title: "None." },
      ok: false,
    });
    action.recordPostEventReview.mockRejectedValueOnce(
      new TypeError("Failed to fetch")
    );
    for (const _case of ["no answer", "connection dropped"]) {
      const view = renderForm();
      type("Parish office to send the flood log.");
      fireEvent.click(screen.getByRole("button", SUBMIT));
      expect(await screen.findByRole("alert")).toHaveTextContent(MAYBE_SAVED);
      expect(
        screen.getByRole("link", { name: "Check the notes in a new tab" })
      ).toHaveAttribute("href", `/desk/alerts/${ALERT_ID}`);
      expect(screen.getByLabelText(NOTE)).toHaveValue(
        "Parish office to send the flood log."
      );
      view.unmount();
    }
    expect(router.refresh).not.toHaveBeenCalled();
  });

  // A disabled fieldset drops keyboard focus to the page body in a browser, so
  // a keyboard user is put back where they were: the note box after a save,
  // the submit button after a failed one.
  it("puts keyboard focus on 'Review note' after a save and on 'Add review note' after a failed one", async () => {
    renderForm();
    type("Parish office to send the flood log.");
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() => expect(screen.getByLabelText(NOTE)).toHaveFocus());
    expect(screen.getByLabelText(NOTE)).toBeEnabled();

    action.recordPostEventReview.mockResolvedValue({
      error: { items: [], kind: "state", status: 409, title: "Not saved." },
      ok: false,
    });
    type("Parish office to send the flood log.");
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await screen.findByRole("alert");
    await waitFor(() =>
      expect(screen.getByRole("button", SUBMIT)).toHaveFocus()
    );
  });
});
