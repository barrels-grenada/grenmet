import { expect, it } from "vitest";
import { failureText, pageAccountReason } from "./page-account";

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

it("tells the person that reason, else the error's own words, else the fallback", () => {
  const data = { detail: "Not done: Ben is signed in now." };
  const refused = Object.assign(new Error("status 412"), { data, status: 412 });
  expect(failureText(refused, "Save failed")).toBe(data.detail);
  expect(failureText(new Error("Offline"), "Save failed")).toBe("Offline");
  expect(failureText(undefined, "Save failed")).toBe("Save failed");
  expect(failureText(undefined)).toBe("Something went wrong");
});
