import type { BookingPublicService } from "@barrelsgd/api-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { addDays, localDay } from "../lib/booking-format";
import type { WaitlistActions } from "../lib/waitlist";
import { WAITLIST_CONFIRMATION, waitlistFailure } from "../lib/waitlist";
import { WaitlistJoin } from "./waitlist-join";

const TZ = "America/Grenada";
const DAY = addDays(localDay(new Date(), TZ), 2);
const SERVICE_ID = "5d6c0a52-7c12-4c53-9e0f-9d8f2b2f6c10";
const CLOSED_NOTE = /not taking waitlist requests/u;
const DAY_CLOSED_NOTE = /not open on this day/u;

const services = [
  {
    id: SERVICE_ID,
    name: "Cut and finish",
    category: null,
    description: null,
    duration_min: 45,
  },
] as unknown as BookingPublicService[];

function actionsWith(
  overrides: Partial<WaitlistActions> = {}
): WaitlistActions {
  return {
    confirmCode: vi.fn().mockResolvedValue({
      ok: true,
      data: { proof: "proof-1", expiresInSeconds: 900 },
    }),
    join: vi.fn().mockResolvedValue({ ok: true, data: { day: DAY } }),
    requestCode: vi.fn().mockResolvedValue({
      ok: true,
      data: { required: true, expiresInSeconds: 900 },
    }),
    ...overrides,
  };
}

function renderJoin(actions: WaitlistActions) {
  return render(
    <WaitlistJoin
      actions={actions}
      day={DAY}
      providers={[]}
      serviceId={SERVICE_ID}
      services={services}
      timeZone={TZ}
      turnstileSiteKey=""
    />
  );
}

async function fillDetails(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Your name"), "Ada Lovelace");
  await user.type(screen.getByLabelText("Email"), "ada@example.com");
}

describe("WaitlistJoin", () => {
  it("asks for a code first and joins with the proof after it is confirmed", async () => {
    const user = userEvent.setup();
    const actions = actionsWith();
    renderJoin(actions);
    await fillDetails(user);

    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );
    expect(actions.requestCode).toHaveBeenCalledWith(
      expect.objectContaining({
        day: DAY,
        email: "ada@example.com",
        serviceId: SERVICE_ID,
      })
    );
    const code = await screen.findByLabelText("Verification code");

    await user.type(code, "123456");
    await user.click(screen.getByRole("button", { name: "Confirm code" }));
    await user.click(
      await screen.findByRole("button", { name: "Join the waitlist" })
    );

    await waitFor(() =>
      expect(actions.join).toHaveBeenCalledWith(
        expect.objectContaining({
          customerEmail: "ada@example.com",
          customerName: "Ada Lovelace",
          day: DAY,
          emailProof: "proof-1",
          providerId: null,
          serviceId: SERVICE_ID,
          website: "",
          window: "any",
        })
      )
    );
    expect(await screen.findByText(WAITLIST_CONFIRMATION)).toBeInTheDocument();
  });

  it("says a wrong code is rejected and keeps the code step open", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      confirmCode: vi.fn().mockResolvedValue(waitlistFailure("code_rejected")),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );
    await user.type(
      await screen.findByLabelText("Verification code"),
      "000000"
    );
    await user.click(screen.getByRole("button", { name: "Confirm code" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That code isn't right"
    );
    expect(screen.getByLabelText("Verification code")).toBeInTheDocument();
  });

  it("shows the full message and does not confirm the entry", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      requestCode: vi.fn().mockResolvedValue({
        ok: true,
        data: { required: false, expiresInSeconds: 0 },
      }),
      join: vi.fn().mockResolvedValue(waitlistFailure("full")),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );
    await user.click(
      await screen.findByRole("button", { name: "Join the waitlist" })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "three open waitlist requests"
    );
    expect(screen.queryByText(WAITLIST_CONFIRMATION)).not.toBeInTheDocument();
  });

  it("drops the proof and asks for the code again when the email must be confirmed", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      requestCode: vi.fn().mockResolvedValue({
        ok: true,
        data: { required: false, expiresInSeconds: 0 },
      }),
      join: vi.fn().mockResolvedValue(waitlistFailure("verification")),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );
    await user.click(
      await screen.findByRole("button", { name: "Join the waitlist" })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "confirm your email address"
    );
    expect(
      screen.getByRole("button", { name: "Email me a code to join" })
    ).toBeInTheDocument();
  });

  it("replaces the form with a plain message once the business has the waitlist off", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      requestCode: vi.fn().mockResolvedValue(waitlistFailure("closed")),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );

    expect(await screen.findByText(CLOSED_NOTE)).toBeInTheDocument();
    expect(screen.queryByLabelText("Your name")).not.toBeInTheDocument();
  });

  it("says the day is closed in plain words and drops the join form", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      requestCode: vi.fn().mockResolvedValue(waitlistFailure("day_closed")),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );

    expect(await screen.findByText(DAY_CLOSED_NOTE)).toBeInTheDocument();
    expect(screen.queryByLabelText("Your name")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("replaces the form with the closed-day message when the join is refused for that reason", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      join: vi.fn().mockResolvedValue(waitlistFailure("day_closed")),
      requestCode: vi.fn().mockResolvedValue({
        ok: true,
        data: { required: false, expiresInSeconds: 0 },
      }),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );
    await user.click(
      await screen.findByRole("button", { name: "Join the waitlist" })
    );

    expect(await screen.findByText(DAY_CLOSED_NOTE)).toBeInTheDocument();
    expect(screen.queryByLabelText("Your name")).not.toBeInTheDocument();
  });

  it("keeps the join form for a fully booked working day", async () => {
    const user = userEvent.setup();
    renderJoin(actionsWith());
    await fillDetails(user);
    expect(
      screen.getByRole("button", { name: "Email me a code to join" })
    ).toBeInTheDocument();
    expect(screen.queryByText(DAY_CLOSED_NOTE)).toBeNull();
  });

  it("checks the name and email before any code is requested", async () => {
    const user = userEvent.setup();
    const actions = actionsWith();
    renderJoin(actions);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter your name"
    );
    expect(actions.requestCode).not.toHaveBeenCalled();
  });
  it("sends one code check when Enter is pressed twice while the check is out", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      confirmCode: vi.fn(() => new Promise<never>(() => undefined)),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );
    const code = await screen.findByLabelText("Verification code");

    await user.type(code, "123456{Enter}{Enter}");

    expect(actions.confirmCode).toHaveBeenCalledTimes(1);
  });

  // Two Enter presses can arrive before React shows the busy state (#2250): the
  // second one must not start a second request either.
  const pressEnterTwice = (field: HTMLElement) => {
    act(() => {
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.keyDown(field, { key: "Enter" });
    });
  };

  it("asks for one code when Enter is pressed twice before the screen updates", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      requestCode: vi.fn(() => new Promise<never>(() => undefined)),
    });
    renderJoin(actions);
    await fillDetails(user);

    pressEnterTwice(screen.getByLabelText("Email"));

    expect(actions.requestCode).toHaveBeenCalledTimes(1);
  });

  it("checks the code once when Enter is pressed twice before the screen updates", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      confirmCode: vi.fn(() => new Promise<never>(() => undefined)),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );
    const code = await screen.findByLabelText("Verification code");
    await user.type(code, "123456");

    pressEnterTwice(code);

    expect(actions.confirmCode).toHaveBeenCalledTimes(1);
  });

  it("joins once when Enter is pressed twice before the screen updates", async () => {
    const user = userEvent.setup();
    const actions = actionsWith({
      join: vi.fn(() => new Promise<never>(() => undefined)),
    });
    renderJoin(actions);
    await fillDetails(user);
    await user.click(
      screen.getByRole("button", { name: "Email me a code to join" })
    );
    await user.type(
      await screen.findByLabelText("Verification code"),
      "123456"
    );
    await user.click(screen.getByRole("button", { name: "Confirm code" }));
    await screen.findByRole("button", { name: "Join the waitlist" });

    pressEnterTwice(screen.getByLabelText("Your name"));

    expect(actions.join).toHaveBeenCalledTimes(1);
  });
});
