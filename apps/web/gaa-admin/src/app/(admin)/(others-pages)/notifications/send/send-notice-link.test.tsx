import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SendNoticeLink } from "./send-notice-link";

const access = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/api-client", () => ({
  useAuthGetEffectiveAccess: access,
}));

const key = "notifications.notice.send";

it("links to the sender from the inbox with organisation-wide access", () => {
  access.mockReturnValue({ data: { all_scope_permission_keys: [key] } });
  render(<SendNoticeLink />);
  expect(screen.getByRole("link", { name: "Send a notice" })).toHaveAttribute(
    "href",
    "/notifications/send"
  );
});

it("hides the link while loading and without organisation-wide access", () => {
  access.mockReturnValue({ data: undefined });
  const view = render(<SendNoticeLink />);
  expect(screen.queryByRole("link")).toBeNull();
  access.mockReturnValue({
    data: { permission_keys: [key], all_scope_permission_keys: [] },
  });
  view.rerender(<SendNoticeLink />);
  expect(screen.queryByRole("link")).toBeNull();
});
