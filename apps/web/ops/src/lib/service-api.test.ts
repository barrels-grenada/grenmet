import {
  authGetEffectiveAccessQueryKey,
  hrGetHrProfileMeQueryKey,
} from "@barrelsgd/api-client";
import { expect, it } from "vitest";
import { serviceApiUrl } from "./service-api";

const API = { apiPrefix: "/api/v1", baseUrl: "https://api.example.test" };
const ask = (path: string, method = "GET") =>
  serviceApiUrl(
    method,
    { pathname: path, search: path.includes("runs") ? "?day=2026-12-30" : "" },
    API
  )?.href;

it.each([
  ["GET", "/api/v1/transport/admin/runs", "?day=2026-12-30"],
  ["POST", "/api/v1/janitorial/grants/3/revoke", ""],
  ["PUT", "/api/v1/stores/requisitions/9f0c", ""],
  ["POST", "/api/v1/auth/sessions/me/step-up", ""],
])("passes on %s %s", (method, path, search) => {
  expect(ask(path, method)).toBe(`https://api.example.test${path}${search}`);
});

it.each([
  ["GET", "/api/v1/users"],
  ["GET", "/api/v1/auth/staff/me"],
  ["GET", "/api/v1/hr/employees"],
  ["PATCH", "/api/v1/hr/profile/me"],
  ["GET", "/api/v1/auth/sessions/me/step-up"],
  ["POST", "/api/v1/auth/sessions/me"],
  ["GET", "/api/v1/transport"],
  ["GET", "/api/v1/janitorial/spec"],
  ["GET", "/api/v1/janitorial/%73pec"],
  ["GET", "/api/v1/transportation/runs"],
  ["GET", "/api/org/gaa/incident"],
])("does not pass on %s %s", (method, path) => {
  expect(ask(path, method)).toBeUndefined();
});

it.each([
  "/api/v1/transport/../users",
  "/api/v1/transport/%2e%2e/users",
  "/api/v1/transport/a%2Fb",
  "/api/v1/transport/%252e%252e/users",
  "/api/v1/transport//users",
  "/api/v1//evil.example/transport/x",
  "/api/v1/transport/a@evil.example",
  "/api/v1/transport/%E0%A4%A",
])("refuses the crooked address %s", (path) => {
  expect(ask(path)).toBeUndefined();
});

it("passes on the read of one's own rights and staff record, and no change of them", () => {
  const [[access], [profile]] = [
    authGetEffectiveAccessQueryKey(),
    hrGetHrProfileMeQueryKey(),
  ];
  for (const { url } of [access, profile]) {
    expect(ask(url)).toBe(`https://api.example.test${url}`);
    expect(ask(url, "PATCH")).toBeUndefined();
  }
});
