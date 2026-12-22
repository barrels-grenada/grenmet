import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  DISSEMINATION_RECORDER_ID,
  DISSEMINATION_RECORDER_NAME,
  postEventReview,
} from "@/test/desk-dissemination.fixture";

vi.mock("@/components/desk/post-event-review-form", () => ({
  PostEventReviewForm: () => (
    <button type="button">Post-event review form</button>
  ),
}));

import { PostEventReviews } from "./post-event-reviews";

const ALERT_ID = "11111111-2222-4333-8444-555555555555";
const NOTES = { name: "Review notes" };
const NOTE_FORM = { name: "Post-event review form" };

describe("PostEventReviews", () => {
  it("is a section named 'Review notes'", () => {
    render(
      <PostEventReviews alertId={ALERT_ID} canRecord={false} reviews={[]} />
    );
    expect(screen.getByRole("region", NOTES)).toBeInTheDocument();
  });

  it("says no note is recorded yet when the list is empty", () => {
    render(
      <PostEventReviews alertId={ALERT_ID} canRecord={false} reviews={[]} />
    );
    expect(screen.getByRole("region", NOTES)).toHaveTextContent(
      "No review note yet."
    );
  });

  it("says the notes could not be loaded, and that this does not mean there are none, never 'No review note yet.', when the read failed", () => {
    render(
      <PostEventReviews alertId={ALERT_ID} canRecord={false} reviews={null} />
    );
    const section = screen.getByRole("region", NOTES);
    expect(section).toHaveTextContent("could not be loaded");
    expect(section).toHaveTextContent("does not mean that there are none");
    expect(section).not.toHaveTextContent("No review note yet.");
  });

  it("keeps the note form when the read failed, so a lesson can still be written", () => {
    render(<PostEventReviews alertId={ALERT_ID} canRecord reviews={null} />);
    expect(screen.getByRole("button", NOTE_FORM)).toBeInTheDocument();
    expect(screen.getByRole("region", NOTES)).toHaveTextContent(
      "could not be loaded"
    );
  });

  it("states each note's Grenada time, recorder and text, never the raw user id, and lists them without the permission", () => {
    render(
      <PostEventReviews
        alertId={ALERT_ID}
        canRecord={false}
        reviews={[postEventReview()]}
      />
    );
    const section = screen.getByRole("region", NOTES);
    expect(section).toHaveTextContent("21 Dec 2026, 14:35 AST");
    expect(section).toHaveTextContent(
      `Recorded by: ${DISSEMINATION_RECORDER_NAME}`
    );
    expect(section).toHaveTextContent(
      "Rain gauges passed the warning level twice."
    );
    expect(section).not.toHaveTextContent(DISSEMINATION_RECORDER_ID);
    expect(screen.queryByRole("button", NOTE_FORM)).toBeNull();
  });

  it("says 'Staff member' when the API knows no name for the writer", () => {
    render(
      <PostEventReviews
        alertId={ALERT_ID}
        canRecord={false}
        reviews={[postEventReview({ recorded_by_name: null })]}
      />
    );
    expect(screen.getByRole("region", NOTES)).toHaveTextContent(
      "Recorded by: Staff member"
    );
  });

  it("shows the note form only when canRecord is true, and the notes either way", () => {
    const reviews = [postEventReview()];
    const { unmount } = render(
      <PostEventReviews alertId={ALERT_ID} canRecord reviews={reviews} />
    );
    expect(screen.getByRole("button", NOTE_FORM)).toBeInTheDocument();
    expect(screen.getByRole("region", NOTES)).toHaveTextContent(
      "Rain gauges passed the warning level twice."
    );
    unmount();

    render(
      <PostEventReviews
        alertId={ALERT_ID}
        canRecord={false}
        reviews={reviews}
      />
    );
    expect(screen.queryByRole("button", NOTE_FORM)).toBeNull();
    expect(screen.getByRole("region", NOTES)).toHaveTextContent(
      "Rain gauges passed the warning level twice."
    );
  });
});
