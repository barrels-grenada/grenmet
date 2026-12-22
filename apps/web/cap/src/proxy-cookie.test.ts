// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { proxy } from "@/proxy";

describe("a deployed app's session cookie", () => {
  it("is read under its __Host- name", () => {
    vi.stubEnv("NODE_ENV", "production");
    const response = proxy(
      new NextRequest("https://cap.barrels.test/desk", {
        headers: { cookie: "__Host-cap_desk_session=abc" },
      })
    );
    expect(response.headers.get("location")).toBeNull();
    vi.unstubAllEnvs();
  });
});
