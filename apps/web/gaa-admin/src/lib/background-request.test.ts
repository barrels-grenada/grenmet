import { describe, expect, it } from "vitest";
import { BACKGROUND_READ, isBackgroundRequest } from "./background-request";

function request(pathname: string, method = "GET", headers = {}) {
  return { headers: new Headers(headers), method, nextUrl: { pathname } };
}

describe("isBackgroundRequest", () => {
  it("treats the bell's unread count as a poll", () => {
    expect(
      isBackgroundRequest(request("/api/v1/notifications/unread-count"))
    ).toBe(true);
  });

  it("treats the bus board's refresh as a poll, not its writes", () => {
    const path = "/api/v1/transport/admin/runs";
    expect(isBackgroundRequest(request(path))).toBe(true);
    expect(isBackgroundRequest(request(path, "PUT"))).toBe(false);
  });

  it("counts every other request as activity", () => {
    expect(isBackgroundRequest(request("/api/v1/hr/employees"))).toBe(false);
    expect(
      isBackgroundRequest(request("/api/v1/notifications/unread-count", "POST"))
    ).toBe(false);
  });

  it("honours the header, which can only shorten a session", () => {
    expect(
      isBackgroundRequest(
        request("/api/v1/hr/employees", "GET", { "x-background-request": "1" })
      )
    ).toBe(true);
    expect(
      isBackgroundRequest(
        request("/api/v1/aviationmet/org/tafs", "GET", BACKGROUND_READ)
      )
    ).toBe(true);
  });
});
