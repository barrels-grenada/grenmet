import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clear: vi.fn(),
  confirm: vi.fn(),
  security: vi.fn(),
  sendCode: vi.fn(),
  client: vi.fn(),
  del: vi.fn(),
  redirect: vi.fn(),
  report: vi.fn(),
  session: vi.fn(),
}));

const { FakeResponseError } = vi.hoisted(() => {
  class HoistedResponseError extends Error {
    data: unknown;
    headers: Headers;
    status: number;
    constructor(
      status: number,
      data: unknown,
      headers: Record<string, string> = {}
    ) {
      super(`failed with status ${status}`);
      this.status = status;
      this.data = data;
      this.headers = new Headers(headers);
    }
  }
  return { FakeResponseError: HoistedResponseError };
});

vi.mock("@barrelsgd/api-client", () => ({
  authConfirmIdentityMe: mocks.confirm,
  authDeleteUserMe: mocks.del,
  authGetAccountSecurity: mocks.security,
  authSendConfirmIdentityCode: mocks.sendCode,
  createClient: mocks.client,
  ResponseError: FakeResponseError,
}));
vi.mock("@barrelsgd/auth/server", () => ({ clearSessionCookie: mocks.clear }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    mocks.redirect(path);
    throw new Error(`REDIRECT ${path}`);
  },
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "http://api",
    authApiPrefix: "/api/v1",
  }),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.session }));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));

import { DELETE_IDLE } from "@/lib/delete-account";
import {
  confirmItsYouAction,
  deleteMyAccountAction,
  sendConfirmCodeAction,
} from "./actions";

const EMPLOYED =
  "You are still employed. Contact HR before deleting your account.";
const REDIRECTED = "REDIRECT /account-deleted";

const ANN = "11111111-1111-4111-8111-111111111111";
const BEN = "22222222-2222-4222-8222-222222222222";

function form(confirmation: string, erase = false): FormData {
  const data = new FormData();
  data.set("account", ANN);
  data.set("confirmation", confirmation);
  if (erase) data.set("erase_business_contacts", "on");
  return data;
}

function apiAnswers(result: Promise<unknown>) {
  mocks.del.mockReturnValue({ unwrap: () => result });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({
    accessToken: "account-token",
    userId: ANN,
  });
  mocks.client.mockImplementation((config: unknown) => ({
    config,
    interceptors: { request: { use: vi.fn() } },
  }));
  mocks.clear.mockResolvedValue(undefined);
  apiAnswers(Promise.resolve({ message: "User deleted successfully" }));
});

describe("deleteMyAccountAction", () => {
  it("refuses without the typed word and calls nothing", async () => {
    const state = await deleteMyAccountAction(DELETE_IDLE, form("delete"));
    expect(state).toEqual({
      status: "error",
      message: "Type DELETE to confirm.",
    });
    expect(mocks.del).not.toHaveBeenCalled();
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it("lands on the page with the final date when the account can be restored", async () => {
    apiAnswers(
      Promise.resolve({
        message: "Your account is closed",
        restorable_until: "2027-01-31T02:30:00Z",
      })
    );
    await expect(
      deleteMyAccountAction(DELETE_IDLE, form("DELETE"))
    ).rejects.toThrow(
      "REDIRECT /account-deleted?until=2027-01-31T02%3A30%3A00Z"
    );
    expect(mocks.clear).toHaveBeenCalledOnce();
  });

  it("sends the days the page promised, and says when they are gone", async () => {
    const gone = "What deleting does has changed, and nothing was deleted.";
    apiAnswers(Promise.reject(new FakeResponseError(409, { detail: gone })));
    const data = form("DELETE");
    data.set("restore_days", "30");
    expect(await deleteMyAccountAction(DELETE_IDLE, data)).toEqual({
      message: gone,
      status: "error",
    });
    expect(mocks.del).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { erase_business_contacts: false, restore_days: 30 },
      })
    );
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it("sends 0 too: the page said that it cannot be undone", async () => {
    const data = form("DELETE");
    data.set("restore_days", "0");
    await expect(deleteMyAccountAction(DELETE_IDLE, data)).rejects.toThrow(
      REDIRECTED
    );
    expect(mocks.del).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { erase_business_contacts: false, restore_days: 0 },
      })
    );
  });

  it("deletes with the person's own token, then clears the cookie and lands on the public page", async () => {
    await expect(
      deleteMyAccountAction(DELETE_IDLE, form("DELETE", true))
    ).rejects.toThrow(REDIRECTED);
    expect(mocks.del).toHaveBeenCalledWith({
      body: { erase_business_contacts: true },
      client: expect.anything(),
    });
    expect(mocks.client).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { Authorization: "Bearer account-token" },
      })
    );
    expect(mocks.clear).toHaveBeenCalledTimes(1);
    expect(mocks.redirect).toHaveBeenCalledWith("/account-deleted");
  });

  it("deletes nothing when another account is signed in now", async () => {
    mocks.session.mockResolvedValue({ accessToken: "ben-token", userId: BEN });
    const state = await deleteMyAccountAction(
      DELETE_IDLE,
      form("DELETE", true)
    );
    expect(state).toEqual({
      status: "error",
      message:
        "Nothing was deleted: another account is signed in now than the one this page was opened for. Reload the page to see which one.",
    });
    expect(mocks.del).not.toHaveBeenCalled();
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it.each(["missing", "empty"])(
    "deletes nothing when the account of the page is %s",
    async (kind) => {
      const data = form("DELETE");
      if (kind === "missing") data.delete("account");
      else data.set("account", "");
      expect(await deleteMyAccountAction(DELETE_IDLE, data)).toEqual({
        status: "error",
        message:
          "Nothing was deleted: this page is out of date. Reload it, then try again.",
      });
      expect(mocks.del).not.toHaveBeenCalled();
    }
  );

  it("does not erase business contacts unless the box is ticked", async () => {
    await expect(
      deleteMyAccountAction(DELETE_IDLE, form("DELETE"))
    ).rejects.toThrow(REDIRECTED);
    expect(mocks.del).toHaveBeenCalledWith(
      expect.objectContaining({ body: { erase_business_contacts: false } })
    );
  });

  it("reports an outage, which names no time to come back", async () => {
    apiAnswers(Promise.reject(new FakeResponseError(503, {})));
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state).toEqual({
      status: "error",
      message: "Your account could not be deleted. Try again in a moment.",
    });
    expect(mocks.report).toHaveBeenCalledTimes(1);
  });

  it("asks to try again in a minute when the API is busy, and reports no fault", async () => {
    apiAnswers(
      Promise.reject(new FakeResponseError(503, {}, { "Retry-After": "60" }))
    );
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state).toEqual({
      status: "error",
      message:
        "Your account is not deleted yet: something is being saved right now. Try again in a minute.",
    });
    expect(mocks.report).not.toHaveBeenCalled();
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it("still reports success when the cookie cannot be cleared", async () => {
    mocks.clear.mockRejectedValue(new Error("cookies are read-only"));
    await expect(
      deleteMyAccountAction(DELETE_IDLE, form("DELETE"))
    ).rejects.toThrow(REDIRECTED);
    expect(mocks.report).toHaveBeenCalledWith(
      expect.any(Error),
      "account-delete-cookie"
    );
  });

  it("asks for a fresh sign-in when there is no session", async () => {
    mocks.session.mockResolvedValue(null);
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state).toEqual({
      status: "error",
      message: "Your sign-in has ended. Sign in again to continue.",
    });
    expect(mocks.del).not.toHaveBeenCalled();
  });

  it("asks to confirm it's you, with what this account needs, when the sign-in is too old", async () => {
    mocks.security.mockReturnValue({
      unwrap: () =>
        Promise.resolve({ has_password: false, totp_enabled: true }),
    });
    apiAnswers(
      Promise.reject(
        new FakeResponseError(403, {
          code: "recent_sign_in_required",
          detail: "For your safety, confirm it's you before deleting.",
        })
      )
    );
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state).toEqual({
      status: "reauth",
      message: "For your safety, confirm it's you before deleting.",
      hasPassword: false,
      twoStep: true,
    });
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("asks to try again, and guesses nothing, when the account details cannot be read", async () => {
    mocks.security.mockReturnValue({
      unwrap: () => Promise.reject(new Error("down")),
    });
    apiAnswers(
      Promise.reject(
        new FakeResponseError(403, { code: "recent_sign_in_required" })
      )
    );
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state).toEqual({
      status: "error",
      message: "We could not check that. Try again in a moment.",
    });
    expect(mocks.report).toHaveBeenCalledWith(
      expect.any(Error),
      "account-delete-proof"
    );
  });

  it("says that the sign-in has ended when it ends during the lookup, and reports nothing", async () => {
    mocks.security.mockReturnValue({
      unwrap: () => Promise.reject(new FakeResponseError(401, {})),
    });
    apiAnswers(
      Promise.reject(
        new FakeResponseError(403, { code: "recent_sign_in_required" })
      )
    );
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state).toEqual({
      status: "error",
      message: "Your sign-in has ended. Sign in again to continue.",
    });
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("shows the API's reason for another 403 (still employed) and keeps the session", async () => {
    apiAnswers(
      Promise.reject(new FakeResponseError(403, { detail: EMPLOYED }))
    );
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state).toEqual({ status: "error", message: EMPLOYED });
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("asks for a fresh sign-in on a 401", async () => {
    apiAnswers(
      Promise.reject(new FakeResponseError(401, { detail: "Not signed in" }))
    );
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state.status).toBe("error");
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure with one plain sentence", async () => {
    apiAnswers(Promise.reject(new Error("network down")));
    const state = await deleteMyAccountAction(DELETE_IDLE, form("DELETE"));
    expect(state).toEqual({
      status: "error",
      message: "Your account could not be deleted. Try again in a moment.",
    });
    expect(mocks.report).toHaveBeenCalledWith(
      expect.any(Error),
      "account-delete"
    );
    expect(mocks.clear).not.toHaveBeenCalled();
  });
});

describe("confirming it's you", () => {
  function proof(values: Record<string, string>): FormData {
    const data = new FormData();
    data.set("account", ANN);
    for (const [key, value] of Object.entries(values)) data.set(key, value);
    return data;
  }

  it.each([
    [BEN, "another account is signed in now"],
    ["", "this page is out of date"],
  ])(
    "checks nothing and sends no code for a page of %j",
    async (account, why) => {
      const confirmed = await confirmItsYouAction(
        proof({ account, password: "my-password-01" })
      );
      expect(confirmed).toEqual({
        ok: false,
        message: expect.stringContaining(`Nothing was confirmed: ${why}`),
      });
      expect(await sendConfirmCodeAction(account)).toEqual({
        ok: false,
        message: expect.stringContaining(`No code was sent: ${why}`),
      });
      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(mocks.sendCode).not.toHaveBeenCalled();
    }
  );

  it("sends the password exactly as typed, with no trimming", async () => {
    mocks.confirm.mockReturnValue({ unwrap: () => Promise.resolve({}) });
    const result = await confirmItsYouAction(
      proof({ password: " my-password-01 ", code: " ", email_code: "" })
    );
    expect(result).toEqual({ ok: true });
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          password: " my-password-01 ",
          email_code: undefined,
          code: undefined,
        },
      })
    );
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it("shows the API's sentence for a wrong proof, and a plain one for a lockout", async () => {
    mocks.confirm.mockReturnValueOnce({
      unwrap: () =>
        Promise.reject(
          new FakeResponseError(400, { detail: "That did not match." })
        ),
    });
    expect(await confirmItsYouAction(proof({ password: "x" }))).toEqual({
      ok: false,
      message: "That did not match.",
    });
    mocks.confirm.mockReturnValueOnce({
      unwrap: () => Promise.reject(new FakeResponseError(429, {})),
    });
    expect(await confirmItsYouAction(proof({ password: "x" }))).toEqual({
      ok: false,
      message: "Too many attempts. Wait a few minutes and try again.",
    });
  });

  it("needs a session, and does not call the API without one", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await confirmItsYouAction(proof({ password: "x" }))).ok).toBe(
      false
    );
    expect((await sendConfirmCodeAction(ANN)).ok).toBe(false);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.sendCode).not.toHaveBeenCalled();
  });

  it("emails a code, or says to wait", async () => {
    mocks.sendCode.mockReturnValueOnce({ unwrap: () => Promise.resolve({}) });
    expect(await sendConfirmCodeAction(ANN)).toEqual({ ok: true });
    mocks.sendCode.mockReturnValueOnce({
      unwrap: () =>
        Promise.reject(
          new FakeResponseError(429, {
            detail: "Wait a minute before asking for another code.",
          })
        ),
    });
    expect(await sendConfirmCodeAction(ANN)).toEqual({
      ok: false,
      message: "Wait a minute before asking for another code.",
    });
  });
});
