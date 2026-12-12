import { describe, expect, it } from "vitest";
import { isStagingOrLocalOrigin } from "./staging-origin";

describe("isStagingOrLocalOrigin", () => {
  it.each([
    "https://gms.staging.barrels.gd",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
    "http://[::1]:3001",
    "http://gms.localhost:3001",
  ])("allows %s", (origin) => {
    expect(isStagingOrLocalOrigin(origin)).toBe(true);
  });

  it.each([
    "https://gms.barrels.gd",
    "https://admin.barrels.gd",
    "https://staging.barrels.gd.evil.example",
    "https://evilstaging.barrels.gd",
    "https://.staging.barrels.gd",
    "ftp://localhost",
    "not a url",
    "",
  ])("refuses %s", (origin) => {
    expect(isStagingOrLocalOrigin(origin)).toBe(false);
  });
});
