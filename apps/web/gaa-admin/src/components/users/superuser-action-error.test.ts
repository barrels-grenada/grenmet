import { NotSentError } from "@barrelsgd/ui/lib/not-sent";
import { expect, it } from "vitest";
import { describeSuperuserFailure, isRefusal } from "./superuser-action-error";

it("knows that a press without signal changed nothing", () => {
  expect(isRefusal(new NotSentError())).toBe(true);
  expect(describeSuperuserFailure(new NotSentError())).toMatchObject({
    message: "You are offline.",
    unexpected: false,
  });
});

it("does not know it for a call that left and got no answer", () => {
  expect(isRefusal(new TypeError("Failed to fetch"))).toBe(false);
  expect(
    describeSuperuserFailure(new TypeError("Failed to fetch")).unexpected
  ).toBe(true);
});
