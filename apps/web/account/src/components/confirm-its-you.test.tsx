// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const { confirmItsYouAction, sendConfirmCodeAction } = vi.hoisted(() => ({
  confirmItsYouAction: vi.fn(),
  sendConfirmCodeAction: vi.fn(),
}));
vi.mock("@/app/delete-account/actions", () => ({
  confirmItsYouAction,
  sendConfirmCodeAction,
}));

import { ANN, onAnnsPage } from "@/test/on-page";
import { ConfirmItsYou } from "./confirm-its-you";

beforeEach(() => vi.clearAllMocks());

it("names the account of the page when it sends a code and when it confirms", async () => {
  sendConfirmCodeAction.mockResolvedValue({ ok: true });
  confirmItsYouAction.mockResolvedValue({ ok: true });
  const onConfirmed = vi.fn();
  render(
    <ConfirmItsYou
      hasPassword={false}
      message="Confirm first."
      onConfirmed={onConfirmed}
      twoStep={false}
    />,
    onAnnsPage
  );
  fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
  await waitFor(() => expect(sendConfirmCodeAction).toHaveBeenCalledWith(ANN));
  await screen.findByText("We sent a 6-digit code to your email address.");
  fireEvent.change(screen.getByLabelText("Code we emailed you"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
  await waitFor(() => expect(onConfirmed).toHaveBeenCalledOnce());
  const sent: FormData = confirmItsYouAction.mock.calls[0]?.[0];
  expect(Object.fromEntries(sent)).toEqual({
    account: ANN,
    email_code: "123456",
  });
});
