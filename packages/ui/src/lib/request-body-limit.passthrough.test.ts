import { describe, expect, it } from "vitest";
import { withRequestBodyLimit } from "./request-body-limit";

// The request handed to the app keeps its address and headers: the URL with
// its query, the method, every header (host included) and the `cf` data.
// Node's Request has no `cf` field and drops it from the init, so `cf` on a
// rebuilt POST is checked in workerd (see the PR), and here only on a GET.
const URL_ = "https://gms.barrels.gd/path/page?x=1&y=two%20words";
const CF = { colo: "KIN", country: "GD" };
const HEADERS = {
  "content-type": "application/json",
  cookie: "session=abc; theme=dark",
  host: "gms.barrels.gd",
  "x-forwarded-host": "gms.barrels.gd",
};

function seen(request: Request) {
  return {
    headers: Object.fromEntries(request.headers),
    method: request.method,
    url: request.url,
  };
}

async function handOn(init: RequestInit) {
  const request = new Request(URL_, { ...init, headers: HEADERS });
  Object.defineProperty(request, "cf", { value: CF });
  let handed: Request | undefined;
  const handler = withRequestBodyLimit((incoming: Request) => {
    handed = incoming;
    return new Response("ok");
  }, 1024);
  await handler(request, {}, {});
  if (!handed) throw new Error("handler was not called");
  return { handed, original: request };
}

describe("withRequestBodyLimit passes the address through", () => {
  it("keeps url, method and headers (host included) on a POST that is rebuilt", async () => {
    const { handed, original } = await handOn({
      body: JSON.stringify({ a: 1 }),
      method: "POST",
    });
    expect(handed).not.toBe(original);
    expect(seen(handed)).toEqual(seen(original));
    expect(handed.url).toBe(URL_);
    expect(handed.headers.get("host")).toBe(original.headers.get("host"));
    expect(handed.headers.get("x-forwarded-host")).toBe("gms.barrels.gd");
    expect(await handed.text()).toBe('{"a":1}');
  });

  it("hands a GET on untouched", async () => {
    const { handed, original } = await handOn({ method: "GET" });
    expect(handed).toBe(original);
    expect(seen(handed)).toEqual(seen(original));
    expect((handed as { cf?: unknown }).cf).toEqual(CF);
  });
});
