import { expect, vi } from "vitest";

/** The form routes as a browser without scripts reaches them, with FastAPI stubbed. */
const ORIGIN = "https://ops.barrels.gd";
export const ID = "00000000-0000-4000-8000-0000000000aa";
const at = "2026-12-20T12:00:00Z";
const MINE = [
  {
    joined_at: at,
    membership_id: "m1",
    organisation: {
      id: "org-1",
      kind: "client",
      name: "Test Airport",
      slug: "gaa",
      status: "active",
    },
    role: "member",
    status: "active",
  },
];

export interface Write {
  body: unknown;
  call: string;
}

/** Answers every read with `read`, keeps every write and answers it with `answer`. */
export function stubFastApi(
  answer: () => Response = () =>
    Response.json({ detail: "The card is out." }, { status: 409 }),
  read: unknown = []
): Write[] {
  const writes: Write[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace("/api/v1", "");
    if (path.endsWith("organisations/mine")) return Response.json(MINE);
    if (init.method === "GET") return Response.json(read);
    writes.push({
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      call: `${init.method} ${path}`,
    });
    return answer();
  });
  return writes;
}

/** The form says that the signed-in person of these tests (`u-me`) opened it. */
export const request = (path: string, body: Record<string, string>) =>
  new Request(`${ORIGIN}/api/org/gaa/${path}`, {
    body: new URLSearchParams({ writer: "u-me", ...body }),
    headers: { host: "ops.barrels.gd", origin: ORIGIN },
    method: "POST",
  });

type Step = (
  request: Request,
  context: { params: Promise<{ id: string; org: string; step: string }> }
) => Promise<Response>;

export const send = (
  post: Step,
  part: string,
  step: string,
  body: Record<string, string>
) =>
  post(request(`${part}/${ID}/${step}`, body), {
    params: Promise.resolve({ id: ID, org: "gaa", step }),
  });

/** A refused plain post keeps the words, says why and sets no cookie. */
export async function keeps(
  response: Response,
  back: string,
  ...words: string[]
) {
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");
  const html = await response.text();
  for (const word of [`href="${back}"`, ...words]) {
    expect(html).toContain(word);
  }
}
