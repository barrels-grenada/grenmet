import { beforeEach, describe, expect, it, vi } from "vitest";

const loadPicture = vi.fn();
vi.mock("@/lib/load-picture", () => ({
  loadPicture: (...args: unknown[]) => loadPicture(...args),
}));
vi.mock("@/lib/session", () => ({
  // A poll that counted as activity would keep an unattended page open.
  getSessionForPoll: () => Promise.resolve({ accessToken: "token-01" }),
}));

import { GET } from "./route";

const SECRET_TEXT = "Spoke to J. Smith about the gate";

beforeEach(() => {
  loadPicture.mockResolvedValue({
    kind: "ok",
    organisationName: "GAA",
    picture: {
      organisation_id: "o",
      generated_at: "2026-12-16T12:00:00Z",
      sections: [
        {
          key: "opslog",
          enabled: true,
          items: [
            {
              id: "e1",
              title: SECRET_TEXT,
              severity: "info",
              occurred_at: "2026-12-16T11:00:00Z",
              valid_until: null,
            },
          ],
        },
      ],
    },
  });
});

const call = (query: string) =>
  GET(new Request(`http://ops.test/api/picture/gaa${query}`), {
    params: Promise.resolve({ org: "gaa" }),
  });

describe("GET /api/picture/[org]", () => {
  it("sends no ops log text to a wall screen", async () => {
    const body = await (await call("?wall=1")).text();
    expect(body).not.toContain("Smith");
    expect(JSON.parse(body).sections[0].items).toHaveLength(1);
  });

  it("still sends the text to the desk view", async () => {
    expect(await (await call("")).text()).toContain(SECRET_TEXT);
  });
});
