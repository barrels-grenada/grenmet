import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({
    email: "ann@example.test",
    full_name: "Ann",
    id: "account-ann",
  }),
}));
vi.mock("./sent-actions", () => ({ recordSent: mocks.record }));

import { SentForm } from "./sent-form";

const NO_TIME = /give the time of a new SPECI/u;
const NOT_YET = /has not come yet today/u;
const METAR = {
  forAt: "2026-12-24T18:00:00.000Z",
  kind: "METAR" as const,
  label: "METAR 18Z",
};

beforeEach(() => {
  vi.setSystemTime(new Date("2026-12-24T18:20:00Z"));
  mocks.record.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const choose = (value: string) =>
  fireEvent.change(screen.getByLabelText("Report"), { target: { value } });

it("records the time that was typed", async () => {
  render(<SentForm reports={[METAR]} sent={[]} />);
  choose(`METAR ${METAR.forAt}`);
  fireEvent.change(screen.getByLabelText("Time it was sent"), {
    target: { value: "14:03" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Record as sent" }));
  await waitFor(() => expect(screen.getByText("Recorded.")).toBeTruthy());
  expect(mocks.record).toHaveBeenCalledWith("account-ann", {
    channel: "edis",
    for_at: METAR.forAt,
    kind: "METAR",
    replaces_id: null,
    sent_at: "2026-12-24T18:03:00.000Z",
  });
});

it("takes a wrong entry back by naming it", async () => {
  render(
    <SentForm
      reports={[METAR]}
      sent={[
        {
          channel: "edis",
          created_at: "2026-12-24T18:04:00Z",
          created_by_name: "Made Up",
          for_at: "2026-12-24T18:00:00Z",
          id: "avs_1",
          kind: "METAR",
          replaces_id: null,
          sent_at: "2026-12-24T18:03:00Z",
        },
      ]}
    />
  );
  choose(`METAR ${METAR.forAt}`);
  expect(
    screen.getByText("Sent 14:03, recorded 14:04 by Made Up")
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Not sent after all" }));
  await waitFor(() => expect(mocks.record).toHaveBeenCalled());
  expect(mocks.record.mock.calls[0]?.[1]).toMatchObject({
    replaces_id: "avs_1",
    sent_at: null,
  });
});

it("asks for the time of a new SPECI and sends nothing without it", () => {
  render(<SentForm reports={[]} sent={[]} />);
  choose("SPECI");
  fireEvent.click(screen.getByRole("button", { name: "Sent just now" }));
  expect(mocks.record).not.toHaveBeenCalled();
  expect(screen.getByText(NO_TIME)).toBeTruthy();
});

it("does not take a SPECI of later today for one of yesterday", () => {
  render(<SentForm reports={[]} sent={[]} />);
  choose("SPECI");
  // It is 14:20.
  fireEvent.change(screen.getByLabelText("Time of the SPECI"), {
    target: { value: "15:12" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sent just now" }));
  expect(mocks.record).not.toHaveBeenCalled();
  expect(screen.getByText(NOT_YET)).toBeTruthy();
});

it("shows which SPECI a Grenada time means", () => {
  render(<SentForm reports={[]} sent={[]} />);
  choose("SPECI");
  const field = screen.getByLabelText("Time of the SPECI");
  fireEvent.change(field, { target: { value: "14:12" } });
  const hint = document.getElementById(
    field.getAttribute("aria-describedby") ?? ""
  );
  expect(hint?.textContent).toContain(
    "This is SPECI 1812Z of Thu 24 Dec, 14:12"
  );
});

it("says that something is typed only while it is on screen", () => {
  render(<SentForm reports={[METAR]} sent={[]} />);
  const typed = () => document.querySelector("[data-unsent]") !== null;
  expect(typed()).toBe(false);
  choose("SPECI");
  fireEvent.change(screen.getByLabelText("Time of the SPECI"), {
    target: { value: "10:00" },
  });
  expect(typed()).toBe(true);
  choose(`METAR ${METAR.forAt}`);
  expect(typed()).toBe(false);
});

it("lets the browser ask before a typed time is lost", () => {
  render(<SentForm reports={[METAR]} sent={[]} />);
  const asks = () =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(asks()).toBe(false);
  choose(`METAR ${METAR.forAt}`);
  fireEvent.change(screen.getByLabelText("Time it was sent"), {
    target: { value: "14:05" },
  });
  expect(asks()).toBe(true);
});

it("is empty again after a SPECI is recorded, so the page refreshes", async () => {
  render(<SentForm reports={[METAR]} sent={[]} />);
  choose("SPECI");
  fireEvent.change(screen.getByLabelText("Time of the SPECI"), {
    target: { value: "14:12" },
  });
  expect(document.querySelector("[data-unsent]")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sent just now" }));
  await waitFor(() => expect(screen.getByText("Recorded.")).toBeTruthy());
  expect(document.querySelector("[data-unsent]")).toBeNull();
  expect(screen.getByLabelText<HTMLSelectElement>("Report").value).toBe("");
  // The time is not kept for the next SPECI either.
  choose("SPECI");
  expect(
    screen.getByLabelText<HTMLInputElement>("Time of the SPECI").value
  ).toBe("");
});

it("starts again with the usual way for another report", () => {
  render(<SentForm reports={[METAR]} sent={[]} />);
  choose("SPECI");
  const how = screen.getByLabelText<HTMLSelectElement>("How");
  fireEvent.change(how, { target: { value: "atc" } });
  choose(`METAR ${METAR.forAt}`);
  expect(how.value).toBe("edis");
});

it("asks once before a SPECI is stored under another day", async () => {
  vi.setSystemTime(new Date("2026-12-24T18:51:00Z"));
  render(<SentForm reports={[]} sent={[]} />);
  choose("SPECI");
  // Meant for tonight, and 17 hours ago when read as the last 21:51.
  const field = screen.getByLabelText("Time of the SPECI");
  fireEvent.change(field, { target: { value: "21:51" } });
  fireEvent.click(screen.getByRole("button", { name: "Sent just now" }));
  expect(mocks.record).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain(
    "SPECI 0151Z is of Wed 23 Dec, 21:51."
  );
  // Another time is another question.
  fireEvent.change(field, { target: { value: "21:52" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sent just now" }));
  fireEvent.click(screen.getByRole("button", { name: "Yes, record it" }));
  await waitFor(() => expect(mocks.record).toHaveBeenCalledTimes(1));
  expect(mocks.record.mock.calls[0]?.[1]).toMatchObject({
    for_at: "2026-12-24T01:52:00.000Z",
    sent_at: "2026-12-24T18:51:00.000Z",
  });
});

it("asks about a time of sending more than three hours ago, and takes no for an answer", () => {
  render(<SentForm reports={[METAR]} sent={[]} />);
  choose(`METAR ${METAR.forAt}`);
  fireEvent.change(screen.getByLabelText("Time it was sent"), {
    target: { value: "11:19" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Record as sent" }));
  expect(screen.getByRole("alert").textContent).toContain(
    "It was sent on Thu 24 Dec, 11:19."
  );
  fireEvent.click(screen.getByRole("button", { name: "No, change the time" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mocks.record).not.toHaveBeenCalled();
});
