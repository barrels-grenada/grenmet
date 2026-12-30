import { expect, it } from "vitest";
import { askToJoinUrl } from "./ask-to-join";

it("goes through the sign-in site and names the app", () => {
  expect(askToJoinUrl("https://auth.barrels.gd/", "ops")).toBe(
    "https://auth.barrels.gd/organisations/join?app=ops"
  );
});
