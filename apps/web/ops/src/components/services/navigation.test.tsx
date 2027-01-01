import { getActiveIds, getTabItems } from "@barrelsgd/admin-kit/lib/navigation";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NO_SERVICES, serviceRights } from "@/lib/service-rights";
import { SERVICES, servicesNavigation } from "./navigation";
import { ServiceLinks } from "./service-links";

const STORES = /^Stores/u;
const access = (...all_scope_permission_keys: string[]) => ({
  all_scope_permission_keys,
  is_superuser: false,
});
const ids = (...args: Parameters<typeof servicesNavigation>) =>
  servicesNavigation(...args).map(({ id, items }) => [
    id,
    items.map((item) => item.id),
  ]);

describe("the services in the menu", () => {
  it("offers none to somebody without a right", () => {
    expect(serviceRights(access("hr.view", "transport.ride"))).toEqual(
      NO_SERVICES
    );
    expect(servicesNavigation(NO_SERVICES)).toEqual([]);
  });

  it("offers none that somebody holds only for themselves or one department", () => {
    const scoped = {
      all_scope_permission_keys: [],
      is_superuser: false,
      permission_keys: ["stores.view", "stores.request"],
    };
    expect(serviceRights(scoped)).toEqual(NO_SERVICES);
  });

  it("offers each with its own right, and all to a superuser", () => {
    expect(ids(serviceRights(access("transport.view")))).toEqual([
      ["services", ["bus"]],
    ]);
    expect(ids(serviceRights({ is_superuser: true }))).toEqual([
      ["services", ["bus", "janitor", "stores"]],
    ]);
  });

  it("offers tickets with the lists of the person's teams", () => {
    const staff = serviceRights(access(), new Set());
    expect(ids(staff)).toEqual([["services", ["tickets"]]]);
    expect(ids(staff, "tickets")).toEqual([
      ["tickets", ["tickets-mine", "tickets-new"]],
    ]);
    expect(
      ids(serviceRights(access(), new Set(["computers"])), "tickets")
    ).toEqual([
      ["tickets", ["tickets-mine", "tickets-new", "tickets-computers"]],
    ]);
    // No key opens them: a superuser without employment has no tickets.
    expect(serviceRights({ is_superuser: true }).tickets).toBe(false);
  });

  it("opens the pages of a service inside it, and the others beside it", () => {
    const rights = serviceRights(access("janitorial.view", "stores.view"));
    expect(ids(rights, "janitor")).toEqual([
      [
        "janitor",
        [
          "janitor-overview",
          "janitor-areas",
          "janitor-shifts",
          "janitor-staff",
          "janitor-setup",
        ],
      ],
      ["services", ["stores"]],
    ]);
  });

  it("offers the problems only to who manages shifts", () => {
    const rights = serviceRights(
      access("janitorial.view", "janitorial.shifts.manage")
    );
    const janitor = servicesNavigation(rights, "janitor");
    expect(janitor[0]?.items.map(({ id }) => id)).toContain("janitor-problems");
    expect(getTabItems(janitor).map(({ title }) => title)).toEqual([
      "Today",
      "Problems",
      "Areas",
      "Shifts",
    ]);
  });

  it.each([
    ["bus", "/bus/runs/2026-12-30/1", "bus-overview"],
    ["bus", "/bus/timetable/4", "bus-timetable"],
    ["janitor", "/janitor/today/3", "janitor-overview"],
    ["janitor", "/janitor/areas/labels", "janitor-areas"],
    ["stores", "/stores/sales/cart", "stores-requisition"],
    ["tickets", "/tickets/new", "tickets-new"],
    ["tickets", "/tickets", "tickets-mine"],
  ] as const)("marks where one is: %s %s", (service, path, id) => {
    const groups = servicesNavigation(NO_SERVICES, service);
    expect([...getActiveIds(groups, path)]).toEqual([id]);
  });
});

describe("the services on the first page", () => {
  it("links to those the person has", () => {
    render(<ServiceLinks rights={serviceRights(access("stores.view"))} />);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: STORES })).toHaveAttribute(
      "href",
      "/stores"
    );
    expect(SERVICES).toHaveLength(4);
  });

  it("says when it does not know them", () => {
    render(<ServiceLinks rights={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load");
  });
});
