import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const search = vi.hoisted(() => ({ value: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search.value),
}));

import { SubscribeStatusView } from "./subscribe-status-view";

beforeEach(() => {
  search.value = "";
});
afterEach(cleanup);

describe("SubscribeStatusView", () => {
  it.each([
    ["confirmed", "You are subscribed"],
    ["unsubscribed", "You are unsubscribed"],
    ["invalid", "That link is not valid"],
  ])("shows the %s answer from the link", (result, title) => {
    search.value = `result=${result}`;
    render(<SubscribeStatusView />);
    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
  });

  it.each(["", "result=toString", "result=nope"])(
    "treats %j as an invalid link",
    (query) => {
      search.value = query;
      render(<SubscribeStatusView />);
      expect(
        screen.getByRole("heading", { name: "That link is not valid" })
      ).toBeInTheDocument();
    }
  );
});
