import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  askToJoin: vi.fn(),
  decideJoinRequest: vi.fn(),
  withdrawJoinRequest: vi.fn(),
}));
const session = vi.hoisted(() => ({ getSession: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));

vi.mock("@/lib/account-organisations", () => ({ bearerClient: vi.fn() }));
vi.mock("@/lib/org-rewards", () => ({ orgClient: vi.fn() }));
vi.mock("@/lib/join-requests", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/join-requests")>()),
  ...api,
}));
vi.mock("@/lib/session", () => session);
vi.mock("@/lib/report-error", () => report);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

const { answerJoinRequestAction, askToJoinAction, withdrawJoinRequestAction } =
  await import("./join-actions");

const ask = (data: FormData, account = "user_a") => {
  if (account) data.set("account", account);
  return askToJoinAction({ notice: "", organisation: "" }, data);
};

const ID = "jreq_0123456789abcdef01234567";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const refusal = (status: number, code?: string) => ({
  data: { code },
  status,
});

beforeEach(() => {
  vi.resetAllMocks();
  session.getSession.mockResolvedValue({
    accessToken: "tok",
    userId: "user_a",
  });
});

describe("askToJoinAction", () => {
  it("sends the name and the app, and keeps the name out of the address", async () => {
    await expect(
      ask(form({ app: "shopkeeper", organisation: " Spice Shop " }))
    ).rejects.toThrow(
      "REDIRECT:/organisations/join?app=shopkeeper&notice=sent"
    );
    expect(api.askToJoin).toHaveBeenCalledWith(
      "tok",
      "Spice Shop",
      "shopkeeper"
    );
  });

  it("drops an unknown app and refuses an empty name without a call", async () => {
    await expect(
      ask(form({ app: "https://evil.example", organisation: "x" }))
    ).resolves.toEqual({ notice: "invalid", organisation: "x" });
    expect(api.askToJoin).not.toHaveBeenCalled();
  });

  it.each([
    [refusal(403), "unverified"],
    [refusal(409, "TOO_MANY_JOIN_REQUESTS"), "too-many"],
    [refusal(409), "already-member"],
    [refusal(429), "wait"],
  ])("turns a refusal into a fixed code (%#)", async (error, notice) => {
    api.askToJoin.mockRejectedValue(error);
    await expect(ask(form({ organisation: "Spice Shop" }))).resolves.toEqual({
      notice,
      organisation: "Spice Shop",
    });
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("reports what it did not expect", async () => {
    api.askToJoin.mockRejectedValue(refusal(500));
    await expect(ask(form({ organisation: "Spice Shop" }))).resolves.toEqual({
      notice: "failed",
      organisation: "Spice Shop",
    });
    expect(report.reportError).toHaveBeenCalledOnce();
  });

  it.each(["user_b", ""])(
    "sends nothing for a page opened for another account (%#)",
    async (account) => {
      await expect(
        ask(form({ app: "shopkeeper", organisation: "Spice Shop" }), account)
      ).rejects.toThrow(
        "REDIRECT:/organisations/join?app=shopkeeper&notice=other-account"
      );
      expect(api.askToJoin).not.toHaveBeenCalled();
    }
  );

  it("goes to sign-in when signed out", async () => {
    session.getSession.mockResolvedValue(null);
    await expect(ask(form({ organisation: "Spice Shop" }))).rejects.toThrow(
      "REDIRECT:/"
    );
    expect(api.askToJoin).not.toHaveBeenCalled();
  });
});

describe("answering and cancelling", () => {
  it("passes the answer on for the named organisation", async () => {
    await expect(
      answerJoinRequestAction(
        form({
          answer: "accept",
          organisation: "org_1",
          request: ID,
          account: "user_a",
        })
      )
    ).rejects.toThrow("notice=request-accepted");
    expect(api.decideJoinRequest).toHaveBeenCalledWith(
      "tok",
      "org_1",
      ID,
      true
    );
  });

  it("refuses a made-up form without a call", async () => {
    await expect(
      answerJoinRequestAction(
        form({
          answer: "accept",
          organisation: "../x",
          request: ID,
          account: "user_a",
        })
      )
    ).rejects.toThrow("REDIRECT:/organisations");
    await expect(
      withdrawJoinRequestAction(form({ request: "../x", account: "user_a" }))
    ).rejects.toThrow("REDIRECT:/organisations");
    expect(api.decideJoinRequest).not.toHaveBeenCalled();
    expect(api.withdrawJoinRequest).not.toHaveBeenCalled();
  });

  it.each(["user_b", ""])(
    "does nothing on a page opened for another account (%#)",
    async (account) => {
      const other = "REDIRECT:/organisations?notice=other-account";
      await expect(
        answerJoinRequestAction(
          form({
            account,
            answer: "accept",
            organisation: "org_1",
            request: ID,
          })
        )
      ).rejects.toThrow(other);
      await expect(
        withdrawJoinRequestAction(form({ account, request: ID }))
      ).rejects.toThrow(other);
      expect(api.decideJoinRequest).not.toHaveBeenCalled();
      expect(api.withdrawJoinRequest).not.toHaveBeenCalled();
    }
  );

  it("cancels for the account of the page", async () => {
    await expect(
      withdrawJoinRequestAction(form({ account: "user_a", request: ID }))
    ).rejects.toThrow("notice=request-cancelled");
    expect(api.withdrawJoinRequest).toHaveBeenCalledWith("tok", ID);
  });

  it("says when somebody answered first or no login is left", async () => {
    const accept = form({
      answer: "accept",
      organisation: "org_1",
      request: ID,
      account: "user_a",
    });
    api.decideJoinRequest.mockRejectedValue(refusal(409));
    await expect(answerJoinRequestAction(accept)).rejects.toThrow(
      "notice=answered"
    );
    api.decideJoinRequest.mockRejectedValue(refusal(402));
    await expect(answerJoinRequestAction(accept)).rejects.toThrow(
      "notice=no-login"
    );
  });
});
