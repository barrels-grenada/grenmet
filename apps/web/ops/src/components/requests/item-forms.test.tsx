import type { FoundItemPublic } from "@barrelsgd/api-client";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ItemForms } from "./item-forms";

const ADA = "req_00000000000000a1";
const BO = "req_00000000000000b2";
const ITEM = {
  description: "Black bag",
  place_found: "Gate 2",
  request_id: BO,
  steps: ["hand_over", "unmatch"],
  storage_place: "Shelf 1",
} as unknown as FoundItemPublic;

afterEach(cleanup);

describe("handing over a found item", () => {
  it("waits when the item belongs to another request than the one followed", () => {
    render(<ItemForms api="/x" item={ITEM} request={ADA} />);
    expect(screen.getByRole("status").textContent).toContain("another request");
    expect(screen.queryByText("Hand it over")).toBeNull();
  });

  it.each([BO, undefined])("is offered when coming from %s", (request) => {
    render(<ItemForms api="/x" item={ITEM} request={request} />);
    expect(screen.getByText("Hand it over")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
