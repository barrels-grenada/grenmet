import type { CapDeliveryChannelPublic } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/desk/alerts/[id]/delivery-actions", () => ({
  retryDelivery: vi.fn(),
}));

import { grenadaTime } from "@/lib/desk/board-time";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";
import { AlertDelivery } from "./alert-delivery";

const PUBLIC_FEED_ROW = /Public feed/u;
const PUSH_ROW = /Browser push/u;
const NOT_LOADED = /could not be loaded/u;
const RETRY_NAME = /^Retry /u;
const ALERT = "11111111-2222-4333-8444-555555555555";
const base = { attempts: 0, key: "email", label: "Email" } as const;
const NO_MAIL = { accepted: 0, failed: 0, skipped: 0, waiting: 0 };

describe("AlertDelivery", () => {
  it("shows only positive email counts and explains acceptance", () => {
    render(
      <AlertDelivery
        alertId={ALERT}
        channels={[
          {
            ...base,
            recipients: { accepted: 117, failed: 3, skipped: 0, waiting: 0 },
            status: "succeeded",
          },
          {
            attempts: 1,
            key: "push",
            label: "Browser push",
            status: "succeeded",
          },
        ]}
      />
    );
    expect(screen.getByText("Sent")).toBeTruthy();
    expect(screen.getByText("117 accepted, 3 failed")).toBeTruthy();
    expect(screen.getByText("Accepted by the mail service.")).toBeTruthy();
    const push = screen.getByRole("row", { name: PUSH_ROW });
    expect(within(push).getByText("Delivered")).toBeTruthy();
  });

  it.each([
    ["no email was queued", "No subscribers", NO_MAIL],
    ["the numbers were deleted", "Result no longer kept", null],
    ["the answer is from before the numbers", "Delivered", undefined],
  ])("says what is known of the emails when %s", (_when, words, recipients) => {
    render(
      <AlertDelivery
        alertId={ALERT}
        channels={[{ ...base, status: "succeeded", recipients }]}
      />
    );
    expect(screen.getByText(words)).toBeTruthy();
  });

  it("shows each channel with status, attempts and the error class", () => {
    const channels: CapDeliveryChannelPublic[] = [
      { ...base, status: "succeeded", attempts: 1 },
      {
        attempts: 3,
        key: "push",
        label: "Browser push",
        last_error_class: "HTTPStatusError",
        status: "failed",
        updated_at: "2026-12-17T12:00:00Z",
      },
      { attempts: 0, key: "wis2box", label: "WIS2", status: "not_configured" },
    ];
    render(<AlertDelivery alertId={ALERT} channels={channels} />);
    const push = screen.getByRole("row", { name: PUSH_ROW });
    expect(within(push).getByText("Failed")).toBeTruthy();
    expect(within(push).getByText("HTTPStatusError")).toBeTruthy();
    expect(within(push).getByText("3")).toBeTruthy();
    expect(screen.getByText("Not set up")).toBeTruthy();
    expect(screen.getByText("Delivered")).toBeTruthy();
  });

  it("says plainly when the read failed, never implying delivery", () => {
    render(<AlertDelivery alertId={ALERT} channels={null} />);
    expect(screen.getByRole("status").textContent).toMatch(NOT_LOADED);
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("the public feed row", () => {
  const feed: CapDeliveryChannelPublic[] = [
    {
      attempts: 0,
      key: "public_feed",
      label: "Public feed",
      status: "succeeded",
    },
    { ...base, status: "succeeded" },
  ];
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const earlier = new Date(Date.now() - 60_000).toISOString();
  const drill = deskAlert({
    info: [deskInfo({ expires: later })],
    lifecycle_state: "PUBLISHED",
    status: "Exercise",
  });

  it("never says Delivered for a published drill", () => {
    render(<AlertDelivery alert={drill} alertId={ALERT} channels={feed} />);
    const row = screen.getByRole("row", { name: PUBLIC_FEED_ROW });
    expect(
      within(row).getByText("On the website, marked as a drill")
    ).toBeTruthy();
    expect(within(row).queryByText("Delivered")).toBeNull();
    // Only the public feed row changes.
    expect(screen.getByText("Delivered")).toBeTruthy();
  });

  it("does not claim a drill is on the website once it has ended, or when it is not public", () => {
    const { rerender } = render(
      <AlertDelivery
        alert={{ ...drill, lifecycle_state: "CANCELLED" }}
        alertId={ALERT}
        channels={feed}
      />
    );
    expect(screen.getByText("No longer on the website")).toBeTruthy();
    for (const hidden of [
      { ...drill, status: "Draft" as const },
      { ...drill, msg_type: "Cancel" as const },
    ]) {
      rerender(
        <AlertDelivery alert={hidden} alertId={ALERT} channels={feed} />
      );
      expect(screen.getByText("Not on the website")).toBeTruthy();
    }
  });

  it("says that a drill is on the website, and when it starts while that is ahead", () => {
    const start = "2099-12-31T16:00:00Z";
    const ahead = deskInfo({ effective: start, expires: null });
    const { rerender } = render(
      <AlertDelivery
        alert={{
          ...drill,
          info: [deskInfo({ expires: earlier }), ahead],
        }}
        alertId={ALERT}
        channels={feed}
      />
    );
    const row = screen.getByRole("row", { name: PUBLIC_FEED_ROW });
    expect(
      within(row).getByText(
        `On the website now, marked as a drill; starts ${grenadaTime(start)}`
      )
    ).toBeTruthy();
    for (const effective of [earlier, null]) {
      rerender(
        <AlertDelivery
          alert={{
            ...drill,
            info: [ahead, deskInfo({ effective, expires: later })],
          }}
          alertId={ALERT}
          channels={feed}
        />
      );
      expect(
        screen.getByText("On the website, marked as a drill")
      ).toBeTruthy();
    }
    rerender(
      <AlertDelivery
        alert={{ ...drill, info: [ahead], lifecycle_state: "CANCELLED" }}
        alertId={ALERT}
        channels={feed}
      />
    );
    expect(screen.getByText("No longer on the website")).toBeTruthy();
  });

  it("says a drill has left the website once every part has ended", () => {
    const { rerender } = render(
      <AlertDelivery
        alert={{ ...drill, info: [deskInfo({ expires: earlier })] }}
        alertId={ALERT}
        channels={feed}
      />
    );
    expect(screen.getByText("No longer on the website")).toBeTruthy();
    for (const expires of [later, null]) {
      rerender(
        <AlertDelivery
          alert={{
            ...drill,
            info: [deskInfo({ expires: earlier }), deskInfo({ expires })],
          }}
          alertId={ALERT}
          channels={feed}
        />
      );
      expect(
        screen.getByText("On the website, marked as a drill")
      ).toBeTruthy();
    }
  });

  it.each([
    ["Actual", "Restricted"],
    ["Actual", "Private"],
    ["Exercise", "Restricted"],
  ] as const)("never says %s %s went to the public feed", (status, scope) => {
    render(
      <AlertDelivery
        alert={{ ...drill, scope, status }}
        alertId={ALERT}
        channels={feed}
      />
    );
    const row = screen.getByRole("row", { name: PUBLIC_FEED_ROW });
    expect(within(row).getByText("Not published to the public")).toBeTruthy();
    expect(within(row).queryByText("Delivered")).toBeNull();
  });

  it("keeps Not sent for an unpublished drill and Delivered for an Actual warning", () => {
    const { rerender } = render(
      <AlertDelivery
        alert={{ ...drill, lifecycle_state: "DRAFT" }}
        alertId={ALERT}
        channels={[{ ...feed[0], status: "not_queued" } as (typeof feed)[0]]}
      />
    );
    expect(screen.getByText("Not sent")).toBeTruthy();
    rerender(
      <AlertDelivery
        alert={{ ...drill, status: "Actual" }}
        alertId={ALERT}
        channels={feed}
      />
    );
    expect(screen.getAllByText("Delivered")).toHaveLength(2);
  });
});

describe("AlertDelivery retry", () => {
  const failed: CapDeliveryChannelPublic[] = [
    { ...base, status: "failed", last_error_class: "HTTPStatusError" },
    { attempts: 1, key: "push", label: "Browser push", status: "succeeded" },
  ];

  it("offers Retry for a failed push job but never for individual emails", () => {
    render(
      <AlertDelivery
        alertId={ALERT}
        canRetry
        channels={[
          {
            ...base,
            recipients: { accepted: 0, failed: 2, skipped: 1, waiting: 0 },
            status: "failed",
          },
          {
            attempts: 1,
            key: "push",
            label: "Browser push",
            status: "failed",
            recipients: null,
          },
        ]}
      />
    );
    expect(screen.getByText("2 failed, 1 skipped")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry Email" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Retry Browser push" })
    ).toBeTruthy();
  });

  it("offers Retry only on a failed channel, only with the permission", () => {
    const { rerender } = render(
      <AlertDelivery alertId={ALERT} canRetry channels={failed} />
    );
    expect(screen.getAllByRole("button", { name: RETRY_NAME })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Retry Email" })).toBeTruthy();
    rerender(<AlertDelivery alertId={ALERT} channels={failed} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers Retry only on a picture once the warning is over", () => {
    render(
      <AlertDelivery
        alertId={ALERT}
        canRetry
        channels={[
          { ...base, status: "failed" },
          { attempts: 1, key: "map", label: "Map image", status: "failed" },
        ]}
        picturesOnly
      />
    );
    expect(screen.getAllByRole("button", { name: RETRY_NAME })).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Retry Map image" })
    ).toBeTruthy();
  });
});
