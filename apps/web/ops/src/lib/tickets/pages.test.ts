import { expect, it } from "vitest";
import { TICKET } from "@/test/ticket-fixtures";
import { TICKET_PAGE, ticketFormPage } from "./pages";

it.each([
  ["/api/tickets/new", "/tickets/new"],
  [`/api/tickets/${TICKET}/pass-on`, `/tickets/${TICKET}`],
])("knows the page of the form that posts to %s", (route, page) => {
  expect(ticketFormPage(route)).toBe(page);
  expect(TICKET_PAGE.test(page)).toBe(true);
});

it.each([
  "/api/tickets/..%2Fgaa/finish",
  "/api/tickets/x/finish",
  "/api/org/gaa/log-entry",
])("knows no page for %s", (route) => {
  expect(ticketFormPage(route)).toBeNull();
});

it.each(["/tickets", "/tickets/team/computers"])(
  "shows an outcome once on %s",
  (page) => {
    expect(TICKET_PAGE.test(page)).toBe(true);
  }
);
