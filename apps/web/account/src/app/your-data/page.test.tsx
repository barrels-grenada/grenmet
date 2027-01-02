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
const CONTACT_FORMS = /contact forms/u;
const FORMS =
  /Messages and data requests sent through a contact form, and request forms such as lost property or assistance\. A form does not prove who typed the address, and a request is the record of the organisation asked\. Ask Barrels Grenada, or the organisation you wrote to\./u;
const AIRPORT_RECORDS =
  /The organisation's own records of its work, such as work orders, inspections, vehicles, keys, tenant handovers, visitor passes, how full a car park was, and security shifts and reports\./u;
const STAFF_BUS =
  /Your saved stop, your check-ins and your undone check-ins on the staff bus, and the runs you drove\./u;
const TYPED =
  /Notes, names and reasons typed with a booking, and the name, phone and address a business has for you\. The booking does not show which account typed them\. Ask the business\./u;
const BEFORE_LINK =
  /from before the business's record was linked to your account, unless you claimed them\. If we have no date for the link, none are in the file\. Some older bookings that you claimed may be missing\. Ask the business\./u;
const LISTS = /Mailing lists that are not confirmed, or that have ended\./u;

describe("YourDataPage", () => {
  it("asks for a sign-in first: a visitor is sent to sign in and back here", async () => {
    await YourDataPage({ searchParams: Promise.resolve({}) });
    expect(requireSession).toHaveBeenCalledWith("/your-data");
  });

  it("says what is in the file and what is not, before the downloads", async () => {
    render(await YourDataPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("heading", { level: 1, name: "Download your data" })
    ).toBeInTheDocument();
    const inFile = screen.getByRole("region", { name: "What is in the file" });
    expect(within(inFile).getAllByRole("listitem").length).toBeGreaterThan(0);
    const notIn = screen.getByRole("region", { name: "What is not in it" });
    expect(within(notIn).getByText(NO_SECRETS)).toBeInTheDocument();
    expect(within(notIn).getByText(EMPLOYER)).toBeInTheDocument();
    expect(within(notIn).getByText(NOT_LINKED)).toBeInTheDocument();
    expect(notIn).toHaveTextContent(
      "Ended roles show their end date. Removed staff roles without dates are missing."
    );
    expect(screen.queryByText(EVERYTHING)).not.toBeInTheDocument();
    expect(
      screen.getByRole("form", { name: "Download form" })
    ).toBeInTheDocument();
  });

  it("says what is left out for rows found through an address, and whom to ask", async () => {
    render(await YourDataPage({ searchParams: Promise.resolve({}) }));
    const notIn = screen.getByRole("region", { name: "What is not in it" });
    for (const words of [
      FORMS,
      AIRPORT_RECORDS,
      STAFF_BUS,
      TYPED,
      BEFORE_LINK,
      LISTS,
    ]) {
      expect(within(notIn).getByText(words)).toBeInTheDocument();
    }
    const inFile = screen.getByRole("region", { name: "What is in the file" });
    expect(inFile).not.toHaveTextContent(CONTACT_FORMS);
  });

  it("shows the notice of a sign-out that failed", async () => {
    render(
      await YourDataPage({
        searchParams: Promise.resolve({ notice: "sign-out-failed" }),
      })
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not sign you out everywhere. Try again."
    );
  });

  it("says the file holds personal data, and that a mail tells of each download", async () => {
    render(await YourDataPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(PERSONAL_DATA)).toBeInTheDocument();
    expect(screen.getByText(TOLD_BY_MAIL)).toBeInTheDocument();
  });
});
