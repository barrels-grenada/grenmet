import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { noticeFromFlash } from "@/lib/notice";
import { proxy } from "@/proxy";

const mode = vi.hoisted(() => ({ nodeEnv: "test" }));
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    env: new Proxy(original.env, {
      get: (target, key, receiver) =>
        key === "NODE_ENV" ? mode.nodeEnv : Reflect.get(target, key, receiver),
    }),
  };
});

const nonce = /'nonce-([A-Za-z0-9+/=]+)'/u;

function request(path: string, cookie?: string) {
  return new NextRequest(`http://localhost:3044${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

describe("proxy", () => {
  it("sends a signed-out visitor to sign-in with the page to return to", () => {
    const response = proxy(request("/gaa"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/gaa");
  });

  it("opens the unlock page, and leaves /unlock to an organisation", () => {
    const page = proxy(request("/auth/unlock?returnTo=%2Fgaa"));
    expect(page.headers.get("location")).toBeNull();
    expect(proxy(request("/unlock")).headers.get("location")).toContain(
      "/signin?returnTo=%2Funlock"
    );
  });

  it("lets the server decide between unlock and sign-in when there is a session", () => {
    const response = proxy(
      request("/signin?returnTo=%2Fgaa", "ops_session=abc")
    );
    expect(response.headers.get("location")).toContain(
      "/auth/start?returnTo=%2Fgaa"
    );
  });

  it("answers 401 to a signed-out poll instead of redirecting it", () => {
    expect(proxy(request("/api/picture/gaa")).status).toBe(401);
  });

  it("lets the health check and a signed-in visitor through", () => {
    expect(proxy(request("/api/health")).headers.get("location")).toBeNull();
    const signedIn = proxy(request("/gaa", "ops_session=abc"));
    expect(signedIn.headers.get("location")).toBeNull();
  });
});

it("leaves a signed-out call of a service page to its own route", () => {
  const { origin } = request("/").nextUrl;
  const response = proxy(
    new NextRequest(`${origin}/api/v1/stores/requisitions/9f0c/submit`, {
      method: "POST",
    })
  );
  expect(response.headers.get("x-middleware-next")).toBe("1");
  expect(response.headers.get("location")).toBeNull();
});

describe("posts without a session cookie", () => {
  const { host, origin } = request("/").nextUrl;
  const otherOrigin = origin.replace("http:", "https:");

  function post(path: string, headers: Record<string, string> = {}) {
    return proxy(
      new NextRequest(`${origin}/api/org/${path}`, {
        method: "POST",
        headers: {
          host,
          origin,
          "content-type": "application/x-www-form-urlencoded",
          ...headers,
        },
      })
    );
  }

  describe.each([
    ["incident", "/gaa"],
    ["log-entry", "/gaa"],
    ["incidents/inc_1/action", "/gaa/incidents/inc_1"],
    ["incidents/inc_1/check", "/gaa/incidents/inc_1"],
    ["incidents/inc_1/close", "/gaa/incidents/inc_1"],
    ["incidents/inc_1/note", "/gaa/incidents/inc_1"],
    ["incidents/inc_1/reopen", "/gaa/incidents/inc_1"],
    ["log/entries/e_1/comment", "/gaa/log/entries/e_1"],
    ["log/entries/e_1/follow-up", "/gaa/log/entries/e_1"],
    ["log/olg_1/handovers", "/gaa/log/handovers"],
    ["log/olg_1/airport", "/gaa/log/airports"],
    ["log/olg_1/summary", "/gaa/log/following?log=olg_1"],
    ["log/olg_1/categories/cat_1/follow", "/gaa/log/following?log=olg_1"],
    ["handovers/h_1/acknowledge", "/gaa/log/handovers/h_1"],
    ["handovers/h_1/take-back", "/gaa/log/handovers/h_1"],
    ["requests/r_1/change", "/gaa/requests/r_1"],
    ["requests/found-items", "/gaa/requests/found-items"],
    ["requests/found-items/i_1/change", "/gaa/requests/found-items/i_1"],
    ["requests/settings", "/gaa/requests/settings"],
  ])("%s", (route, returnTo) => {
    const path = `gaa/${route}`;
    const page = returnTo.split("?", 1)[0] ?? "/";

    it("sends a form through sign-in to its page", () => {
      const response = post(`${path}?returnTo=/other`, {
        referer: `${origin}/x`,
      });
      expect(response.status).toBe(303);
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.origin).toBe(origin);
      expect(location.pathname).toBe("/signin");
      expect(location.searchParams.get("returnTo")).toBe(returnTo);
      const name = `ops_lost${page.replaceAll("/", ".")}`;
      const flash = response.cookies.get(name);
      expect(flash).toMatchObject({
        httpOnly: true,
        maxAge: 600,
        path: "/",
        sameSite: "lax",
        value: "signed-out.post",
      });
      expect(noticeFromFlash(flash?.value)).toEqual({
        good: false,
        text: "Your session ended. This was not saved. Please enter it again.",
      });
      const cookies = `ops_session=abc; ${name}=${flash?.value}`;
      const returned = proxy(request(page, cookies));
      expect(returned.headers.get("set-cookie")).toContain(
        `${name}=; Path=/; Max-Age=0`
      );
      expect(returned.headers.get("x-middleware-set-cookie")).toBeNull();
    });

    it("keeps JSON responses for JSON posts", async () => {
      const response = post(path, { "content-type": "application/json" });
      expect(response.status).toBe(401);
      expect(response.cookies.getAll()).toEqual([]);
      expect(await response.json()).toEqual({ error: "signed-out" });
    });

    it("refuses a cross-origin form before redirecting", () => {
      const response = post(path, { origin: otherOrigin });
      expect(response.status).toBe(403);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.get("location")).toBeNull();
    });
  });

  it("gives the lost post cookie a __Host- name in production", () => {
    mode.nodeEnv = "production";
    try {
      const name = "__Host-ops_lost.gaa";
      const cookie = post("gaa/incident").cookies.get(name);
      expect(cookie).toMatchObject({ path: "/", secure: true });
      const returned = proxy(
        request("/gaa", `ops_session=abc; ${name}=signed-out.post`)
      );
      expect(returned.headers.get("set-cookie")).toContain(
        `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`
      );
    } finally {
      mode.nodeEnv = "test";
    }
  });

  it.each(["%2Fother/incidents/inc_1/note", "gaa/incidents/%2Fother/note"])(
    "falls back to home for an invalid path %s",
    (path) => {
      const response = post(path, { referer: `${otherOrigin}/x` });
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.searchParams.get("returnTo")).toBe("/");
      expect(response.cookies.getAll()).toEqual([]);
    }
  );
});

describe("proxy content security policy", () => {
  it("sends no policy outside production", () => {
    const response = proxy(request("/", "ops_session=abc"));
    expect(
      response.headers.get("content-security-policy-report-only")
    ).toBeNull();
    expect(response.headers.get("content-security-policy")).toBeNull();
  });

  it("sends a fresh nonce per request, with strict-dynamic and no unsafe-inline", () => {
    mode.nodeEnv = "production";
    try {
      const policy = () =>
        proxy(request("/", "ops_session=abc")).headers.get(
          "content-security-policy"
        ) ?? "";
      const a = policy();
      const b = policy();
      expect(nonce.exec(a)?.[1]).toBeTruthy();
      expect(nonce.exec(a)?.[1]).not.toBe(nonce.exec(b)?.[1]);
      const scriptSrc =
        a.split("; ").find((part) => part.startsWith("script-src ")) ?? "";
      expect(scriptSrc).toContain("'strict-dynamic'");
      expect(scriptSrc).not.toContain("unsafe-inline");
    } finally {
      mode.nodeEnv = "test";
    }
  });

  it.each(["/signin?returnTo=%2Fgaa&_rsc=abc12", "/auth/start?_rsc=abc12"])(
    "answers a client fetch of %s without a cross-origin redirect",
    (path) => {
      const response = proxy(request(path));
      expect(response.status).toBe(204);
      expect(response.headers.get("location")).toBeNull();
    }
  );
});

describe("the incident notice", () => {
  const cookies = "ops_session=abc; ops_flash=ok.check";

  it("expires the notice on the incident path after the first render", () => {
    const response = proxy(request("/gaa/incidents/inc_1", cookies));
    expect(response.headers.get("set-cookie")).toContain(
      "ops_flash=; Path=/gaa/incidents/inc_1; Max-Age=0"
    );
    expect(response.headers.get("x-middleware-set-cookie")).toBeNull();
  });

  it("leaves other paths and unsafe cookie paths alone", () => {
    for (const path of ["/gaa/incidents", "/gaa/incidents/inc_1;Domain=x"]) {
      const response = proxy(request(path, cookies));
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
});

it("spends the first-log notice on the log page as it is served", () => {
  const response = proxy(
    request(
      "/gaa/log?log=olg_first",
      "ops_session=abc; ops_log_flash=opened.log-start; ops_lost.gaa.log=signed-out.post"
    )
  );
  expect(response.headers.get("set-cookie")).toContain(
    "ops_log_flash=; Path=/gaa/log; Max-Age=0"
  );
  expect(response.headers.get("set-cookie")).toContain(
    "ops_lost.gaa.log=; Path=/; Max-Age=0"
  );
});

it("leaves a log notice and both drafts alone on the handover page", () => {
  const response = proxy(
    request(
      "/gaa/log/handovers",
      "ops_session=abc; ops_log_flash=conflict.log-start; ops_flash=invalid.entry; ops_log_draft0=log; ops_draft0=handover"
    )
  );
  expect(response.headers.get("set-cookie")).toContain(
    "ops_flash=; Path=/gaa/log/handovers"
  );
  expect(response.headers.get("set-cookie")).not.toContain("ops_log_flash");
});

describe("the safety notice", () => {
  it.each(["/gaa/safety", "/gaa/safety/new", "/gaa/safety/safety/cas_1"])(
    "is spent on %s as the page is served",
    (path) => {
      const cookies = "ops_session=abc; ops_flash=ok.issue-new";
      const response = proxy(request(path, cookies));
      expect(response.headers.get("set-cookie")).toContain(
        `ops_flash=; Path=${path}; Max-Age=0`
      );
    }
  );
});

describe("the handover notice", () => {
  const cookies = "ops_session=abc; ops_flash=conflict.entry";

  it("is spent as the handover list is served, so a reload has none", () => {
    const response = proxy(request("/gaa/log/handovers", cookies));
    expect(response.headers.get("set-cookie")).toContain(
      "ops_flash=; Path=/gaa/log/handovers; Max-Age=0"
    );
  });

  it("is spent on the page of the logs' airports too", () => {
    const response = proxy(request("/gaa/log/airports", cookies));
    expect(response.headers.get("set-cookie")).toContain(
      "ops_flash=; Path=/gaa/log/airports; Max-Age=0"
    );
  });

  it("is spent on the log preferences page", () => {
    const response = proxy(request("/gaa/log/following?log=olg_1", cookies));
    expect(response.headers.get("set-cookie")).toContain(
      "ops_flash=; Path=/gaa/log/following; Max-Age=0"
    );
  });

  it("is left alone on other pages", () => {
    for (const path of ["/gaa/log", "/a;Domain=x/log/handovers"]) {
      const response = proxy(request(path, cookies));
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
});
