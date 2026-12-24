import { describe, expect, it } from "vitest";
import { line } from "@/test/request-fixtures";
import { answersOf, mailWords } from "./words";

describe("answersOf", () => {
  it("shows the answers in words and leaves out what was not filled in", () => {
    expect(
      answersOf({
        kind: "assistance",
        needs: ["wheelchair", "guiding"],
        direction: "departing",
        travel_date: "2027-01-09",
        flight_number: "XX 123",
        note: null,
      })
    ).toEqual([
      { label: "Help needed", text: "Wheelchair, A person to guide the way" },
      { label: "Flight", text: "Departing" },
      { label: "Day of travel", text: "Saturday, 9 January 2027" },
      { label: "Flight number", text: "XX 123" },
    ]);
  });

  it("keeps a zero, which is an answer", () => {
    const answers = answersOf({
      kind: "cold_storage",
      company: "Example Foods",
      goods: "Fish",
      pieces: 10,
      weight_kg: 400,
      min_temperature_c: 0,
      max_temperature_c: 4,
      start_date: "2027-01-09",
      end_date: "2027-01-10",
    });
    expect(answers).toContainEqual({
      label: "Lowest temperature (°C)",
      text: "0",
    });
  });
});

describe("mailWords", () => {
  it("never claims a mail that did not leave", () => {
    const said = (mail: "waiting" | "sent" | "not_sent" | null, text = true) =>
      mailWords(line({ mail, sent_to_sender: text }));
    expect(said("sent")).toBe("Mailed to the sender.");
    expect(said("waiting")).toBe("The mail to the sender has not left yet.");
    expect(said("not_sent")).toBe("The mail to the sender was not sent.");
    expect(said(null)).toContain("no longer known");
    expect(said(null, false)).toBeNull();
  });
});
