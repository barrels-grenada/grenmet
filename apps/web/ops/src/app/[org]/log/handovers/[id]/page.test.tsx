import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({ byMe: false }));

const update = {
  text: "Still waiting",
  author_name: "Alex Sample",
  created_at: "2026-12-21T05:40:00Z",
};

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/menu", () => ({
  menuFor: () => Promise.resolve({ requests: false, safety: false }),
}));
vi.mock("@/lib/session", () => ({
  requireSession: () => Promise.resolve({ userId: "user-a" }),
}));
vi.mock("@/lib/handover", () => ({
  HANDOVER_CONFLICTS: {},
  loadHandover: () =>
    Promise.resolve({
      kind: "ok",
      organisationName: "Example Airport",
      handover: {
        id: "olh_1",
        log_id: "olg_1",
        log_name: "Operations",
        period_from: "2026-12-20T22:00:00Z",
        period_to: "2026-12-21T10:00:00Z",
        note: null,
        created_at: "2026-12-21T10:00:00Z",
        previous_period_to: null,
        private_item_count: 0,
        acknowledger_missed_private: 0,
        acknowledged_at: null,
        withdrawn_at: null,
        created_by_me: made.byMe,
        open_items_since: 0,
        open_count: 1,
        open_omitted: 0,
        closed_count: 0,
        closed_omitted: 0,
        closed_items: [],
        open_items: [
          {
            entry_id: "ole_1",
            occurred_at: "2026-12-21T03:15:00Z",
            text: "Light out",
            automatic: false,
            private: false,
            edited_since: false,
            updates_omitted: 0,
            closed_at: null,
            updates: [update, update],
          },
        ],
      },
    }),
}));

import HandoverPage from "./page";

afterEach(cleanup);

describe("the handover page", () => {
  it.each([
    { button: "Acknowledge handover", byMe: false },
    { button: "Withdraw this handover", byMe: true },
  ])("says who opened it: $button", async ({ button, byMe }) => {
    made.byMe = byMe;
    render(
      await HandoverPage({
        params: Promise.resolve({ org: "gaa", id: "olh_1" }),
      })
    );
    const { form } = screen.getByRole<HTMLButtonElement>("button", {
      name: button,
    });
    expect(form?.querySelector('[name="writer"]')).toHaveValue("user-a");
  });

  it("lists two identical updates without a repeated key", async () => {
    const errors = vi.spyOn(console, "error");
    render(
      await HandoverPage({
        params: Promise.resolve({ org: "gaa", id: "olh_1" }),
      })
    );
    const list = screen.getByRole("list", { name: "Updates" });
    expect(list.children).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
  });
});
