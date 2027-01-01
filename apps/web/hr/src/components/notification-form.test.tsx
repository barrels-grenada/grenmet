import type { NotificationSettingPublic } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NotificationForm } from "./notification-form";

vi.mock("@/app/[orgSlug]/setup/notifications/actions", () => ({
  saveNotificationAction: vi.fn(),
}));

const setting: NotificationSettingPublic = {
  audience: "Reviewers",
  body_template: "A request is ready.",
  customised: false,
  default_body_template: "A request is ready.",
  default_roles: [],
  default_title_template: "Review requested",
  description: "A request is ready for review.",
  email_enabled: true,
  email_mutable: true,
  enabled: true,
  event_key: "review.requested",
  label: "Review requested",
  params: {},
  recipient_roles: [],
  snoozable: true,
  title_template: "Review requested",
  variables: [],
};

it("shows fixed notification wording as read-only and other wording as editable", () => {
  const { rerender } = render(
    <NotificationForm
      orgSlug="sample"
      setting={{ ...setting, fixed_text: true }}
    />
  );
  const title = screen.getByRole("textbox", { name: "Title" });
  const message = screen.getByRole("textbox", { name: "Message" });
  expect(title).toHaveValue(setting.title_template);
  expect(message).toHaveValue(setting.body_template);
  expect(title).toHaveAttribute("readonly");
  expect(message).toHaveAttribute("readonly");

  rerender(<NotificationForm orgSlug="sample" setting={setting} />);

  expect(title).not.toHaveAttribute("readonly");
  expect(message).not.toHaveAttribute("readonly");
});
