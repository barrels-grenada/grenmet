// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { AskToJoin } from "./ask-to-join";

it("leads to the page where a person names their organisation", () => {
  render(<AskToJoin app="bus" authUrl="https://auth.barrels.gd" />);
  expect(
    screen.getByRole("link", { name: "Ask to join" }).getAttribute("href")
  ).toBe("https://auth.barrels.gd/organisations/join?app=bus");
});
