import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { OfficialProduct } from "@/components/official-product";

const ISSUED = /Issued by/u;
const NOT_OFFICIAL = /not an official forecast/iu;

it("names the issuer, the product and both times", () => {
  render(
    <OfficialProduct
      issuedAt="2026-12-16T12:00:00Z"
      issuer="Trinidad and Tobago Met Service"
      title="SIGMET"
      validUntil="2026-12-16T18:00:00Z"
    >
      <p>body</p>
    </OfficialProduct>
  );
  expect(screen.getByText("Official product")).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { level: 2, name: "SIGMET" })
  ).toBeInTheDocument();
  expect(
    screen.getByText("Trinidad and Tobago Met Service")
  ).toBeInTheDocument();
  expect(screen.getByText(ISSUED).textContent).toContain("valid until");
  expect(screen.getByText("body")).toBeInTheDocument();
});

it("omits times it was not given and never says guidance", () => {
  render(
    <OfficialProduct issuer="GMS" title="METAR TGPY">
      <p>x</p>
    </OfficialProduct>
  );
  const line = screen.getByText(ISSUED).textContent ?? "";
  expect(line).not.toContain("valid until");
  expect(line).not.toContain("issued ");
  expect(screen.queryByText(NOT_OFFICIAL)).toBeNull();
});
