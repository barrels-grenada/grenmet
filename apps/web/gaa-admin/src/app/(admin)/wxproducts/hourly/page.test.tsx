import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import Page from "./page";

vi.mock("@/components/wxproducts/eregister", () => ({
  ERegister: ({ keepsTyped }: { keepsTyped: boolean }) => (
    <p>register{keepsTyped ? " that keeps" : ""}</p>
  ),
}));
const mocks = vi.hoisted(() => ({ on: new Set<string>() }));
vi.mock("@/lib/switched-on", () => ({ switchedOn: async () => mocks.on }));
vi.mock("@/components/wxproducts/data-export", () => ({
  DataExport: ({ kind }: { kind: string }) => <p>export {kind}</p>,
}));

it("renders the register with the register export", async () => {
  render(await Page());
  expect(screen.getByText("register")).toBeInTheDocument();
  expect(screen.getByText("export register")).toBeInTheDocument();
});

it("keeps what is typed only while its release switch is on", async () => {
  mocks.on = new Set(["eregister-keeps-typed"]);
  render(await Page());
  expect(screen.getByText("register that keeps")).toBeInTheDocument();
});
