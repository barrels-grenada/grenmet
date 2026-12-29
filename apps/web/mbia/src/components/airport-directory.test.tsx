import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { AirportDirectory } from "@/components/airport-directory";

it("shows the place that was chosen, starting before security", async () => {
  const { container } = render(<AirportDirectory />);
  const before = screen.getByRole("button", { name: "Before security" });
  const arrivals = screen.getByRole("button", { name: "Arrivals" });
  expect(before).toHaveAttribute("aria-pressed", "true");
  expect(container.querySelector("#place-arrivals")).toHaveClass("hidden");

  await userEvent.click(arrivals);
  expect(arrivals).toHaveAttribute("aria-pressed", "true");
  expect(before).toHaveAttribute("aria-pressed", "false");
  expect(container.querySelector("#place-arrivals")).not.toHaveClass("hidden");
  expect(container.querySelector("#place-before")).toHaveClass("hidden");
});
