import { describe, expect, it } from "vitest";
import { authOriginOf, parseEnv } from "@/env";

describe("parseEnv API origin", () => {
  it("is empty when unset, so the scanner refuses to check tickets", () => {
    expect(parseEnv({}).VITE_API_URL).toBe("");
    expect(parseEnv({ VITE_API_URL: "  " }).VITE_API_URL).toBe("");
  });

  it("keeps the origin of an https API", () => {
    expect(
      parseEnv({ VITE_API_URL: "https://api.example.test/api/v1" }).VITE_API_URL
    ).toBe("https://api.example.test");
  });

  it("allows plain http only on this machine", () => {
    expect(
      parseEnv({ VITE_API_URL: "http://localhost:8000" }).VITE_API_URL
    ).toBe("http://localhost:8000");
    expect(
      parseEnv({ VITE_API_URL: "http://api.example.test" }).VITE_API_URL
    ).toBe("");
  });

  it("refuses a value that is not a URL", () => {
    expect(parseEnv({ VITE_API_URL: "api" }).VITE_API_URL).toBe("");
  });
});

describe("parseEnv sign-in origin", () => {
  it("defaults to auth.barrels.gd and refuses an unsafe or unreadable value", () => {
    expect(parseEnv({}).VITE_AUTH_URL).toBe("https://auth.barrels.gd");
    expect(authOriginOf("http://auth.barrels.gd")).toBe(
      "https://auth.barrels.gd"
    );
    expect(authOriginOf("not a url")).toBe("https://auth.barrels.gd");
  });

  it("accepts the staging address and a local one", () => {
    expect(authOriginOf("https://auth.staging.barrels.gd/x")).toBe(
      "https://auth.staging.barrels.gd"
    );
    expect(authOriginOf("http://localhost:3000")).toBe("http://localhost:3000");
  });
});
