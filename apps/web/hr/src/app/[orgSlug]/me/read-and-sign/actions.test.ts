import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmReadSign } from "@/lib/hr-read-sign";
import { confirmReadSignAction } from "./actions";

const ORG = vi.hoisted(() => ({
  id: "org-1",
  slug: "gaa",
  name: "GAA",
  scope: "SELF" as const,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    state: "granted",
    organisation: ORG,
    organisations: [ORG],
  })),
}));
vi.mock("@/lib/hr-read-sign", () => ({ confirmReadSign: vi.fn() }));

const ID = "44444444-4444-4444-8444-444444444444";
const IDLE = { status: "idle" as const, message: "" };

function ticked() {
  const data = new FormData();
  data.set("page_account", "signed-in");
  data.set("understood", "on");
  return data;
}

const sendConfirmReadSign = (
  org: string,
  id: string | null,
  previous: Parameters<typeof confirmReadSignAction>[0],
  data = new FormData()
) => {
  data.set("page_account", "signed-in");
  data.set("org_slug", org);
  data.set("version_id", id ?? "");
  return confirmReadSignAction(previous, data);
};

beforeEach(() => vi.mocked(confirmReadSign).mockReset());

describe("confirmReadSignAction", () => {
  it("needs the box ticked", async () => {
    const state = await sendConfirmReadSign("gaa", ID, IDLE, new FormData());
    expect(state.status).toBe("error");
    expect(confirmReadSign).not.toHaveBeenCalled();
  });

  it("confirms, and passes on that the document must be opened first", async () => {
    vi.mocked(confirmReadSign).mockResolvedValueOnce({
      ok: true,
      value: {} as never,
    });
    expect((await sendConfirmReadSign("gaa", ID, IDLE, ticked())).status).toBe(
      "done"
    );
    vi.mocked(confirmReadSign).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "Open the document before you confirm it",
    });
    expect(await sendConfirmReadSign("gaa", ID, IDLE, ticked())).toEqual({
      status: "error",
      message: "Open the document before you confirm it",
    });
  });
});
