import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChannelHealth } from "./channel-health";

describe("ChannelHealth", () => {
  it("lists each channel in words", () => {
    render(
      <ChannelHealth
        chips={[
          { label: "Webhook Radio: enabled", tone: "ok" },
          { label: "Delivery jobs: 2 of the last 9 failed", tone: "bad" },
        ]}
      />
    );
    const list = screen.getByRole("list", { name: "Outbound channels" });
    expect(list).toHaveTextContent("Webhook Radio: enabled");
    expect(list).toHaveTextContent("2 of the last 9 failed");
  });

  it("links a chip that has somewhere to go", () => {
    render(
      <ChannelHealth
        chips={[
          {
            href: "/desk/alerts/abc",
            label: "Delivery jobs: 1 of the last 2 failed",
            tone: "bad",
          },
        ]}
      />
    );
    expect(
      screen.getByRole("link", {
        name: "Delivery jobs: 1 of the last 2 failed",
      })
    ).toHaveAttribute("href", "/desk/alerts/abc");
  });

  it("an unreadable status is not an all-clear", () => {
    render(<ChannelHealth chips={null} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "could not be loaded. This is not an all-clear"
    );
  });

  it("says plainly when nothing is set up", () => {
    render(<ChannelHealth chips={[]} />);
    expect(
      screen.getByText("No webhook is set up and no delivery job has run yet.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
  });
});
