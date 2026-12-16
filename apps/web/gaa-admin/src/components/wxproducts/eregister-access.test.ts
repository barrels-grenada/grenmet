import { expect, it } from "vitest";
import { holdsRegisterAccess } from "./eregister-access";

const access = (keys: string[], is_superuser = false) => ({
  is_superuser,
  permission_keys: keys,
});

it("is true for any one of the three register read keys", () => {
  for (const key of ["eregister.observe", "eregister.qc", "eregister.send"]) {
    expect(holdsRegisterAccess(access([key]))).toBe(true);
  }
});

it("is false before access loads and without a register key", () => {
  expect(holdsRegisterAccess(undefined)).toBe(false);
  expect(holdsRegisterAccess(access(["eregister.observations.email"]))).toBe(
    false
  );
});

it("is true for a superuser", () => {
  expect(holdsRegisterAccess(access([], true))).toBe(true);
});
