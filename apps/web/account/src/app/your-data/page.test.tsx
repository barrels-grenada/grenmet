// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/account-page", () => ({
  AccountPage: ({
    children,
    title,
  }: {
    children: React.ReactNode;
    title: string;
  }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "token" })),
}));
vi.mock("./export-form", () => ({
  ExportForm: () => <form aria-label="Download form" />,
}));

import { requireSession } from "@/lib/session";
import YourDataPage from "./page";

const EMPLOYER = /ask your HR team/u;
const NO_SECRETS = /never given out/u;
const PERSONAL_DATA = /holds personal data, so keep it in a safe place/u;
const TOLD_BY_MAIL = /tell you by email each time your data is downloaded/u;
const NOT_LINKED = /not linked to your account\. Claim past bookings/u;
const EVERYTHING = /everything/iu;

describe("YourDataPage", () => {
  it("asks for a sign-in first: a visitor is sent to sign in and back here", async () => {
    await YourDataPage();
    expect(requireSession).toHaveBeenCalledWith("/your-data");
  });

  it("says what is in the file and what is not, before the downloads", async () => {
    render(await YourDataPage());
    expect(
      screen.getByRole("heading", { level: 1, name: "Download your data" })
    ).toBeInTheDocument();
    const inFile = screen.getByRole("region", { name: "What is in the file" });
    expect(within(inFile).getAllByRole("listitem").length).toBeGreaterThan(0);
    const notIn = screen.getByRole("region", { name: "What is not in it" });
    expect(within(notIn).getByText(NO_SECRETS)).toBeInTheDocument();
    expect(within(notIn).getByText(EMPLOYER)).toBeInTheDocument();
    expect(within(notIn).getByText(NOT_LINKED)).toBeInTheDocument();
    expect(screen.queryByText(EVERYTHING)).not.toBeInTheDocument();
    expect(
      screen.getByRole("form", { name: "Download form" })
    ).toBeInTheDocument();
  });

  it("says the file holds personal data, and that a mail tells of each download", async () => {
    render(await YourDataPage());
    expect(screen.getByText(PERSONAL_DATA)).toBeInTheDocument();
    expect(screen.getByText(TOLD_BY_MAIL)).toBeInTheDocument();
  });
});
