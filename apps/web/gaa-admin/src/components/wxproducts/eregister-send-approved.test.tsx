import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  email: vi.fn(),
  observations: vi.fn(),
  publish: vi.fn(),
  sends: vi.fn(),
}));

vi.mock("@barrelsgd/api-client", () => ({
  createClient: () => ({ interceptors: { request: { use: vi.fn() } } }),
  eregisterEmailRegisterObservation: mocks.email,
  eregisterListObservationSends: mocks.sends,
  eregisterListRegisterObservations: mocks.observations,
  eregisterPublishRegisterObservation: mocks.publish,
  useAuthGetEffectiveAccess: () => mocks.access(),
}));

import { SendApprovedHour } from "./eregister-send-approved";

const APPROVED = {
  body: { air_temp: "0287", source: "eregister-workbook" },
  coded: "AAXX 04031 78958",
  id: "11111111-1111-4111-8111-111111111111",
  kind: "SYNOP",
  observed_at: "2027-01-04T03:00:00Z",
  state: "accepted",
  station_id: "78958",
};
const WIS2 = { name: "Send this hour to WIS2" };
const EMAIL = { name: "Email this hour" };
const STATEMENT = "The old system did not send this hour";
const SENDING_OFF =
  "Sending is off for station 78958, so nothing can be sent. You can still look at an hour.";

function holding(...keys: string[]) {
  mocks.access.mockReturnValue({
    data: { is_superuser: false, permission_keys: keys },
  });
}

function choose(day = "2027-01-04", hour = "03") {
  fireEvent.change(screen.getByLabelText("Date (UTC)"), {
    target: { value: day },
  });
  fireEvent.change(screen.getByLabelText("Hour (UTC)"), {
    target: { value: hour },
  });
  fireEvent.click(screen.getByRole("button", { name: "Show this hour" }));
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  holding("eregister.observations.publish", "eregister.observations.email");
  mocks.observations.mockResolvedValue({ data: { observations: [APPROVED] } });
  mocks.sends.mockResolvedValue({ data: { sends: [] } });
  mocks.publish.mockResolvedValue({ data: { status: "queued" } });
  mocks.email.mockResolvedValue({ data: { status: "queued" } });
});

describe("SendApprovedHour", () => {
  it("is not shown without a send permission", () => {
    holding("eregister.observe", "eregister.observations.accept");
    const { container } = render(
      <SendApprovedHour sending="on" settings={null} station="78958" />
    );
    expect(container.textContent).toBe("");
  });

  it.each([
    ["eregister.observations.publish", WIS2, EMAIL],
    ["eregister.observations.email", EMAIL, WIS2],
  ])("shows only the send that %s allows", async (key, shown, hidden) => {
    holding(key);
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    await screen.findByRole("button", shown);
    expect(screen.queryByRole("button", hidden)).toBeNull();
  });

  it("looks up the approved observation of that hour and shows it read-only", async () => {
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    expect((await screen.findByTestId("approved-hour")).textContent).toBe(
      "Station 78958: Monday 4 January 2027, 03:00 UTC (Sunday 3 January 2027, 23:00 in Grenada)"
    );
    expect(mocks.observations.mock.calls[0]?.[0]).toMatchObject({
      query: {
        kind: "SYNOP",
        observed_from: "2027-01-04T03:00:00.000Z",
        observed_to: "2027-01-04T04:00:00.000Z",
        state: "accepted",
        station_id: "78958",
      },
    });
    expect(screen.getByText("AAXX 04031 78958")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  });

  it("sends the approved observation only after it is confirmed", async () => {
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    fireEvent.click(await screen.findByRole("button", WIS2));
    expect(mocks.publish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(mocks.publish).toHaveBeenCalledTimes(1));
    expect(mocks.publish.mock.calls[0]?.[0]).toMatchObject({
      body: { old_system_did_not_send: false, resend: false },
      path: { observation_id: APPROVED.id },
    });
    expect(mocks.email).not.toHaveBeenCalled();
  });

  it("shows the hour but sends nothing while sending is off", async () => {
    render(<SendApprovedHour sending="off" settings={null} station="78958" />);
    expect(screen.getByText(SENDING_OFF)).toBeTruthy();
    choose();
    for (const name of [WIS2, EMAIL]) {
      const button = await screen.findByRole("button", name);
      expect((button as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(screen.queryByRole("group", { name: "Confirm send" })).toBeNull();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  });

  it("takes an open confirmation away when sending is switched off", async () => {
    const card = (sending: "off" | "on") => (
      <SendApprovedHour sending={sending} settings={null} station="78958" />
    );
    const { rerender } = render(card("on"));
    choose();
    fireEvent.click(await screen.findByRole("button", WIS2));
    expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
    rerender(card("off"));
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  // The API decides then: a switch that could not be read may be on.
  it("leaves the sends open while the switch is not known", async () => {
    render(
      <SendApprovedHour sending="unknown" settings={null} station="78958" />
    );
    choose();
    const button = await screen.findByRole("button", WIS2);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(SENDING_OFF)).toBeNull();
  });

  it("asks for the statement before an hour from before sending was switched on", async () => {
    mocks.email.mockResolvedValueOnce({
      data: undefined,
      error: { before_sending_on: true, detail: "Not sent" },
      response: { status: 409 },
    });
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    fireEvent.click(await screen.findByRole("button", EMAIL));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    const box = await screen.findByRole("checkbox", { name: STATEMENT });
    const confirm = screen.getByRole("button", { name: "Confirm" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(
      within(screen.getByRole("group", { name: "Confirm send" })).getByTestId(
        "statement-hour"
      ).textContent
    ).toContain("03:00 UTC");
    fireEvent.click(box);
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.email).toHaveBeenCalledTimes(2));
    expect(mocks.email.mock.calls[1]?.[0]).toMatchObject({
      body: { old_system_did_not_send: true },
      path: { observation_id: APPROVED.id },
    });
  });

  it("shows what was already sent, and why the last send failed", async () => {
    mocks.sends.mockResolvedValue({
      data: {
        sends: [
          {
            attempts: 1,
            id: "s1",
            last_error: "wis2box refused the file",
            observation_id: APPROVED.id,
            queued_at: "2027-01-04T03:05:00Z",
            status: "failed",
            target: "wis2",
          },
        ],
      },
    });
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    expect(await screen.findByText("WIS2 failed 03:05Z")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "The last send did not go out: wis2box refused the file"
    );
  });

  it("says when the hour has no approved observation", async () => {
    mocks.observations.mockResolvedValue({ data: { observations: [] } });
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    expect(
      await screen.findByText("There is no approved observation for this hour.")
    ).toBeTruthy();
    expect(screen.queryByRole("button", WIS2)).toBeNull();
  });

  it("says when the register could not be read", async () => {
    mocks.observations.mockResolvedValue({
      data: undefined,
      error: { detail: "down" },
    });
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The register could not be read"
    );
  });

  it("takes the observation away when another hour is chosen", async () => {
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    await screen.findByRole("button", WIS2);
    fireEvent.change(screen.getByLabelText("Hour (UTC)"), {
      target: { value: "04" },
    });
    expect(screen.queryByRole("button", WIS2)).toBeNull();
    expect(screen.queryByTestId("approved-hour")).toBeNull();
  });

  it("drops an answer for an hour that is no longer chosen", async () => {
    let answer: (value: unknown) => void = () => undefined;
    mocks.observations.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    render(<SendApprovedHour sending="on" settings={null} station="78958" />);
    choose();
    mocks.observations.mockResolvedValue({ data: { observations: [] } });
    choose("2027-01-05", "06");
    await screen.findByText("There is no approved observation for this hour.");
    await act(async () => answer({ data: { observations: [APPROVED] } }));
    expect(screen.queryByTestId("approved-hour")).toBeNull();
  });
});
