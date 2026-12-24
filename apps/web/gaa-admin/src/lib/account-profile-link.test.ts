import { expect, it } from "vitest";
import { accountProfileHref } from "./account-profile-link";

it("points at the account app beside the portal", () => {
  expect(accountProfileHref("gms.barrels.gd", false)).toBe(
    "https://account.barrels.gd/profile"
  );
  expect(accountProfileHref("gms.staging.barrels.gd", false)).toBe(
    "https://account.staging.barrels.gd/profile"
  );
});

it("uses the account port in development, and nothing elsewhere", () => {
  expect(accountProfileHref("localhost:3001", true)).toBe(
    "http://localhost:3018/profile"
  );
  expect(accountProfileHref("gms.barrels.gd.evil.test", false)).toBeUndefined();
  expect(accountProfileHref(null, true)).toBeUndefined();
});
