import type { GmsProTaf } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { TAF_ISSUER, TafList } from "@/components/taf-list";

const TAF: GmsProTaf = {
  aerodrome: "TGPY",
  issued_at: "2026-12-16T11:00:00Z",
  message_type: "TAF",
  text: "TAF TGPY 161100Z 1612/1712 09012KT 9999 FEW020=",
  valid_from: "2026-12-16T12:00:00Z",
  valid_to: "2026-12-17T12:00:00Z",
};
const NONE_ISSUED = /No TAF has been issued yet/u;

it("frames each TAF as an official GMS product with its text", () => {
  render(
    <TafList tafs={[TAF, { ...TAF, aerodrome: "TGLB", message_type: "AMD" }]} />
  );
  expect(
    screen.getByRole("heading", { level: 2, name: "TAF TGPY" })
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { level: 2, name: "AMD TGLB" })
  ).toBeInTheDocument();
  expect(screen.getAllByText(TAF_ISSUER)).toHaveLength(2);
  expect(TAF_ISSUER).toBe("Grenada Meteorological Service");
  expect(screen.getAllByText("Official product")).toHaveLength(2);
  expect(
    screen.getAllByText(TAF.text, { exact: false }).length
  ).toBeGreaterThan(0);
});

it("says nothing is issued when the list is empty", () => {
  render(<TafList tafs={[]} />);
  expect(screen.getByRole("status")).toHaveTextContent(NONE_ISSUED);
  expect(screen.queryByText("Official product")).toBeNull();
});
