import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import Page from "./page";

vi.mock("@/components/wxproducts/eregister", () => ({
  ERegister: () => <p>register</p>,
}));
vi.mock("@/components/wxproducts/data-export", () => ({
  DataExport: ({ kind }: { kind: string }) => <p>export {kind}</p>,
}));

it("renders the register with the register export", () => {
  render(<Page />);
  expect(screen.getByText("register")).toBeInTheDocument();
  expect(screen.getByText("export register")).toBeInTheDocument();
});
