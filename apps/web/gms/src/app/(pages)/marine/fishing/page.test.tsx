import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@/components/pages/published-products", () => ({
  PublishedProducts: () => null,
}));

import FishingPage from "./page";

it("keeps small open boats in port for gale and storm warnings, and for a green alert", () => {
  render(<FishingPage />);
  const advice = screen.getByText("stay in port", { exact: false });
  expect(advice).toHaveTextContent(
    "If an alert or warning for small craft, a gale warning or a storm warning is in effect, small open boats such as pirogues should stay in port."
  );
  expect(advice).toHaveTextContent(
    "For them this holds even when the alert is green."
  );
});
