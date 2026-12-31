// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SignInForm } from "./SignInForm";

vi.mock("@/app/actions", () => ({ signInAction: vi.fn() }));

const AGREEMENT_TEXT = /By continuing, you agree to the/u;
const TERMS_LINK = /^Terms/u;
const PRIVACY_LINK = /^Privacy Notice/u;

it("shows one agreement line, below the last button, as the first screen does", () => {
  render(<SignInForm appName={null} codeHref={null} returnTo="/continue" />);

  const line = screen.getByText(AGREEMENT_TEXT);
  const google = screen.getByRole("link", { name: "Continue with Google" });
  expect(within(line).getByRole("link", { name: TERMS_LINK })).toHaveAttribute(
    "href",
    "https://barrels.gd/terms"
  );
  expect(
    within(line).getByRole("link", { name: PRIVACY_LINK })
  ).toHaveAttribute("href", "https://barrels.gd/privacy");
  expect(google.compareDocumentPosition(line)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
});
