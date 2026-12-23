import { beforeEach, describe, expect, it, vi } from "vitest";
import { listMyOrganisations } from "@/lib/api";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import { GET } from "./route";

vi.mock("@/lib/api", () => ({ listMyOrganisations: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));

const SESSION = {
  accessToken: "token",
  email: "person@example.test",
  name: "Person",
};

describe("GET /api/refresh-check", () => {
  beforeEach(() => {
    vi.mocked(getSession).mockReset();
    vi.mocked(listMyOrganisations).mockReset();
    vi.mocked(reportError).mockClear();
  });

  it("says yes without any data when the page's first calls work", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION);
    vi.mocked(listMyOrganisations).mockResolvedValue([]);
    const answer = await GET();
    expect(answer.status).toBe(204);
    expect(answer.headers.get("Cache-Control")).toBe("no-store");
    expect(answer.body).toBeNull();
    expect(listMyOrganisations).toHaveBeenCalledWith("token");
  });

  it("lets an ended session refresh, which leads to sign-in", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    expect((await GET()).status).toBe(204);
    expect(listMyOrganisations).not.toHaveBeenCalled();
  });

  it("says no while the API is down", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION);
    vi.mocked(listMyOrganisations).mockRejectedValue(new Error("down"));
    expect((await GET()).status).toBe(503);
    vi.mocked(getSession).mockRejectedValue(new Error("down"));
    expect((await GET()).status).toBe(503);
    expect(reportError).toHaveBeenCalledTimes(2);
  });
});
