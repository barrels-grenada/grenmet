import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const actions = vi.hoisted(() => ({
  createWebhook: vi.fn(),
  updateWebhook: vi.fn(),
}));
vi.mock("@/app/desk/integrations/actions", () => actions);

import { describeDeskError } from "@/lib/desk/errors";
import { openDeskFor } from "@/lib/desk/page-account";
import { STAFF_ID } from "@/test/desk-gate.fixture";
import { WebhookManager } from "./webhook-manager";

openDeskFor(STAFF_ID);

const HOOK = {
  id: "11111111-2222-4333-8444-555555555555",
  name: "Partner",
  status: "ACTIVE",
  url: "https://hooks.example.test/cap",
};
const SECRET = "s3cret-value-shown-once";
const PUBLIC_HOST = /public host/u;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("WebhookManager", () => {
  it("says plainly when no webhook is configured", () => {
    render(<WebhookManager webhooks={[]} />);
    expect(
      screen.getByText("Not configured: no webhook endpoint is set up.")
    ).toBeInTheDocument();
  });

  it("shows the signing secret once after create, then never again", async () => {
    actions.createWebhook.mockResolvedValue({
      data: {
        created_at: "2026-11-29T00:00:00Z",
        id: HOOK.id,
        name: "Partner",
        signing_secret: SECRET,
        status: "ACTIVE",
        updated_at: "2026-11-29T00:00:00Z",
        url: HOOK.url,
      },
      ok: true,
    });
    render(<WebhookManager webhooks={[]} />);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Partner" },
    });
    fireEvent.change(screen.getByLabelText("Receiver URL"), {
      target: { value: HOOK.url },
    });
    fireEvent.submit(screen.getByRole("form", { name: "Add a webhook" }));

    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(actions.createWebhook).toHaveBeenCalledWith(
      {
        name: "Partner",
        url: HOOK.url,
      },
      STAFF_ID
    );

    fireEvent.click(screen.getByRole("button", { name: "I have copied it" }));
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
  });

  it("never renders a secret for a listed webhook", () => {
    render(<WebhookManager webhooks={[HOOK]} />);
    expect(screen.getByText("Partner", { selector: "h2" })).toBeInTheDocument();
    // The secret panel is the only element that renders a <code> value.
    expect(document.querySelector("code")).toBeNull();
  });

  it("disables an active webhook by status, not by deleting it", async () => {
    actions.updateWebhook.mockResolvedValue({ data: HOOK, ok: true });
    render(<WebhookManager webhooks={[HOOK]} />);
    fireEvent.click(screen.getByRole("button", { name: "Disable webhook" }));

    await waitFor(() =>
      expect(actions.updateWebhook).toHaveBeenCalledWith(
        HOOK.id,
        {
          status: "INACTIVE",
        },
        STAFF_ID
      )
    );
    expect(router.refresh).toHaveBeenCalled();
  });

  it("shows the refusal from the server when a URL is refused", async () => {
    actions.createWebhook.mockResolvedValue({
      error: describeDeskError({
        data: {
          detail: "Webhook URL must be an https address on a public host.",
        },
        status: 422,
      }),
      ok: false,
    });
    render(<WebhookManager webhooks={[]} />);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Bad" },
    });
    fireEvent.change(screen.getByLabelText("Receiver URL"), {
      target: { value: "https://127.0.0.1/x" },
    });
    fireEvent.submit(screen.getByRole("form", { name: "Add a webhook" }));
    expect(await screen.findByText(PUBLIC_HOST)).toBeInTheDocument();
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
  });
});
