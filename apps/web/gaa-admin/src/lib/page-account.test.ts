import { expect, it } from "vitest";
import { pageAccountReason } from "./page-account";

it("passes on the reason of a write refused because of the account of its page", () => {
  const data = { detail: "Not done: Ben is signed in now." };
  expect(pageAccountReason({ data, status: 412 })).toBe(data.detail);
});

it.each([
  undefined,
  null,
  new Error("Offline"),
  { status: 412 },
  { data: { detail: "No access." }, status: 403 },
])("leaves every other failure to the page: %j", (error) => {
  expect(pageAccountReason(error)).toBeNull();
});
