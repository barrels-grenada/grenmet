// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const askToJoinAction = vi.hoisted(() => vi.fn());
vi.mock("@/app/organisations/join-actions", () => ({ askToJoinAction }));

import { AskToJoinForm } from "./ask-to-join-form";
import { PageAccountProvider } from "./page-account";

const FIVE_OPEN = /five open requests/u;

afterEach(cleanup);

it("keeps the typed name when the request was refused", async () => {
  askToJoinAction.mockResolvedValue({
    notice: "too-many",
    organisation: "Spice Shop",
  });
  render(
    <PageAccountProvider account="user_a">
      <AskToJoinForm appKey="bus" email="kim@example.com" />
    </PageAccountProvider>
  );
  const field = screen.getByLabelText("Organisation name or code");
  fireEvent.change(field, { target: { value: "Spice Shop" } });
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(FIVE_OPEN);
  expect(field).toHaveValue("Spice Shop");
  const sent = askToJoinAction.mock.calls[0]?.[1] as FormData;
  expect(sent.get("app")).toBe("bus");
  expect(sent.get("account")).toBe("user_a");
});
