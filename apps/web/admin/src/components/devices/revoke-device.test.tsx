import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ revokeDeviceAction: vi.fn() }));
const dialog = vi.hoisted(() => ({
  action: undefined as ((data: FormData) => Promise<void>) | undefined,
}));

vi.mock("@/app/(console)/devices/actions", () => actions);
vi.mock("@/app/(console)/step-up-actions", () => ({
  redeemPasskeyStepUpAction: vi.fn(),
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));
// As Next's: only a redirect is thrown again.
vi.mock("next/navigation", () => ({
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) {
      throw error;
    }
  },
}));
// Hands the test the function the confirm button runs.
vi.mock("@/components/confirm-action-dialog", () => ({
  ConfirmActionDialog: (props: {
    action: (data: FormData) => Promise<void>;
  }) => {
    dialog.action = props.action;
    return null;
  },
}));

const { RevokeDevice } = await import("./revoke-device");

describe("RevokeDevice", () => {
  it("lets a redirect to sign in through", async () => {
    actions.revokeDeviceAction.mockRejectedValue(
      new Error("NEXT_REDIRECT /signin")
    );
    render(
      <RevokeDevice
        deviceId="dev_1"
        label="Terminal 1"
        organisationName="Example Airfield"
        revoked={false}
        tokenPrefix="a1b2c3d4"
      />
    );
    await expect(dialog.action?.(new FormData())).rejects.toThrow(
      "NEXT_REDIRECT /signin"
    );
  });
});
