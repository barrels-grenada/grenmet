import type { Route } from "next";
import { expect, it } from "vitest";
import { accountOfReturn, returnForAccount } from "./return-for-account";

/** The address that passes the given screens on its way to `target`. */
function by(screens: string[], target: string): Route {
  return screens.reduceRight(
    (next, screen) => `${screen}?${new URLSearchParams({ returnTo: next })}`,
    target
  ) as Route;
}

it.each([
  ["/continue?app=a&state=b", "/continue?app=a&state=b&account=ann"],
  // Another account's id is replaced, never kept beside the new one.
  [
    "/continue?app=a&account=ben&state=b",
    "/continue?app=a&account=ann&state=b",
  ],
  // A screen on the way carries it in its own return address.
  [
    "/passkeys/new?returnTo=%2Fcontinue%3Fapp%3Da%26account%3Dben",
    "/passkeys/new?returnTo=%2Fcontinue%3Fapp%3Da%26account%3Dann",
  ],
  // Other spellings of the same address: a slash at the end, the full address.
  ["/continue/?app=a", "/continue?app=a&account=ann"],
  ["http://localhost:3000/continue?app=a", "/continue?app=a&account=ann"],
  ["http://localhost:3000/continue/?app=a", "/continue?app=a&account=ann"],
  [
    by(["/agree/"], "http://localhost:3000/continue/?app=a"),
    by(["/agree"], "/continue?app=a&account=ann"),
  ],
  // Two screens on the way.
  [
    by(["/agree", "/passkeys/new"], "/continue?app=a&account=ben"),
    by(["/agree", "/passkeys/new"], "/continue?app=a&account=ann"),
  ],
  ["/agree?returnTo=%2Fapps", "/agree?returnTo=%2Fapps"],
  ["/agree?returnTo=continue", "/agree?returnTo=continue"],
  ["/agree?returnTo=%2F%2F%5B", "/agree?returnTo=%2F%2F%5B"],
  ["/apps?returnTo=%2Fcontinue", "/apps?returnTo=%2Fcontinue"],
  ["//docs.barrels.gd/continue", "//docs.barrels.gd/continue"],
  ["/", "/"],
  ["https://docs.barrels.gd/continue", "https://docs.barrels.gd/continue"],
])("%s -> %s", (returnTo, expected) => {
  expect(returnForAccount(returnTo as Route, "ann")).toBe(expected);
});

it("keeps the phone app's request as it was", () => {
  const request = new URLSearchParams({
    app: "salesbus",
    state: "s".repeat(16),
    code_challenge: "c".repeat(43),
    code_challenge_method: "S256",
    redirect_uri: "https://salesbus.barrels.gd/?a=1&b=2",
  });
  const path = `/continue?${request}` as Route;
  expect(returnForAccount(path, "ann")).toBe(`${path}&account=ann`);
});

it("has nothing to add without a return address", () => {
  expect(returnForAccount(null, "ann")).toBeNull();
});

it("reads two screens deep, and writes one deeper for a screen that asks", () => {
  const two = by(["/agree", "/passkeys/new"], "/continue?account=ben");
  expect(accountOfReturn(two)).toBe("ben");
  const asked = by(["/passkeys/new"], two);
  expect(accountOfReturn(asked)).toBeNull();
  expect(returnForAccount(asked, "ann")).toBe(
    by(["/passkeys/new", "/agree", "/passkeys/new"], "/continue?account=ann")
  );
  const deeper = by(["/agree"], asked);
  expect(returnForAccount(deeper, "ann")).toBe(deeper);
});

it.each([
  ["/continue?app=a&account=ann", "ann"],
  ["/continue?app=a", null],
  ["/continue/?account=ann", "ann"],
  ["http://localhost:3000/continue?account=ann", "ann"],
  [by(["/agree", "/passkeys/new"], "/continue?account=ann"), "ann"],
  [by(["/agree"], "/apps?account=ann"), null],
  ["/apps?account=ann", null],
  ["//docs.barrels.gd/continue?account=ann", null],
  [null, null],
])("the account of %s is %s", (returnTo, expected) => {
  expect(accountOfReturn(returnTo)).toBe(expected);
});

it("leaves an address that is too long as it is, at once", () => {
  const long = `/continue?${"account&".repeat(120_000)}` as Route;
  const nested =
    `/agree?${"returnTo&".repeat(100_000)}returnTo=%2Fcontinue` as Route;
  const started = performance.now();
  expect(returnForAccount(long, "ann")).toBe(long);
  expect(returnForAccount(nested, "ann")).toBe(nested);
  expect(accountOfReturn(long)).toBeNull();
  expect(performance.now() - started).toBeLessThan(500);
});

it("still names the account on a phone app's longest address", () => {
  const request = new URLSearchParams({
    app: "a".repeat(31),
    state: "s".repeat(200),
    code_challenge: "c".repeat(43),
    code_challenge_method: "S256",
    redirect_uri: `https://salesbus.barrels.gd/${"/".repeat(472)}`,
  });
  const path = by(["/agree", "/passkeys/new"], `/continue?${request}`);
  expect(accountOfReturn(returnForAccount(path, "ann"))).toBe("ann");
});
