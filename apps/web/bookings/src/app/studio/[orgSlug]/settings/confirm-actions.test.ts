import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, session } from "@/test/studio";

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/studio-api", () => ({
  confirmIdentity: vi.fn(),
  getConfirmNeeds: vi.fn(),
  sendConfirmCode: vi.fn(),
}));

import { getSession } from "@/lib/session";
import {
  confirmIdentity,
  getConfirmNeeds,
  sendConfirmCode,
} from "@/lib/studio-api";
import {
  confirmItsYouAction,
  confirmNeedsAction,
  sendConfirmCodeAction,
} from "./confirm-actions";

const signedIn = () => vi.mocked(getSession).mockResolvedValue(session);
const signedOut = () => vi.mocked(getSession).mockResolvedValue(null);

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) {
    data.set(name, value);
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("confirmNeedsAction", () => {
  it("asks the API what to collect, with the session's token", async () => {
    signedIn();
    vi.mocked(getConfirmNeeds).mockResolvedValue({
      hasPassword: true,
      twoStep: true,
    });
    expect(await confirmNeedsAction()).toEqual({
      ok: true,
      hasPassword: true,
      twoStep: true,
    });
    expect(getConfirmNeeds).toHaveBeenCalledWith("tok");
  });

  it("asks to sign in again without a session", async () => {
    signedOut();
    const result = await confirmNeedsAction();
    expect(result.ok).toBe(false);
    expect(getConfirmNeeds).not.toHaveBeenCalled();
  });

  it("turns a refused session into a sign-in sentence", async () => {
    signedIn();
    vi.mocked(getConfirmNeeds).mockRejectedValue(apiError(401));
    const result = await confirmNeedsAction();
    expect(result).toMatchObject({ ok: false });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure and keeps the wording plain", async () => {
    signedIn();
    vi.mocked(getConfirmNeeds).mockRejectedValue(new Error("boom"));
    const result = await confirmNeedsAction();
    expect(result).toMatchObject({ ok: false });
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("sendConfirmCodeAction", () => {
  it("emails the code", async () => {
    signedIn();
    vi.mocked(sendConfirmCode).mockResolvedValue({});
    expect(await sendConfirmCodeAction()).toEqual({ ok: true });
    expect(sendConfirmCode).toHaveBeenCalledWith("tok");
  });

  it("needs a session", async () => {
    signedOut();
    expect(await sendConfirmCodeAction()).toMatchObject({ ok: false });
    expect(sendConfirmCode).not.toHaveBeenCalled();
  });

  it("says so when too many codes were asked for", async () => {
    signedIn();
    vi.mocked(sendConfirmCode).mockRejectedValue(apiError(429));
    expect(await sendConfirmCodeAction()).toMatchObject({ ok: false });
  });

  it("uses the API's own sentence for a 429 that has one", async () => {
    signedIn();
    vi.mocked(sendConfirmCode).mockRejectedValue(
      apiError(429, { detail: "Try again in 3 minutes." })
    );
    expect(await sendConfirmCodeAction()).toEqual({
      ok: false,
      message: "Try again in 3 minutes.",
    });
  });
});

describe("confirmItsYouAction", () => {
  it("sends the password untrimmed and the codes trimmed, skipping blanks", async () => {
    signedIn();
    vi.mocked(confirmIdentity).mockResolvedValue({});
    const result = await confirmItsYouAction(
      form({ password: " pass word ", email_code: "", code: " 123456 " })
    );
    expect(result).toEqual({ ok: true });
    expect(confirmIdentity).toHaveBeenCalledWith("tok", {
      password: " pass word ",
      code: "123456",
    });
  });

  it("sends the emailed code for an account with no password", async () => {
    signedIn();
    vi.mocked(confirmIdentity).mockResolvedValue({});
    await confirmItsYouAction(form({ email_code: " 654321 " }));
    expect(confirmIdentity).toHaveBeenCalledWith("tok", {
      email_code: "654321",
    });
  });

  it("needs a session", async () => {
    signedOut();
    expect(await confirmItsYouAction(form({ password: "x" }))).toMatchObject({
      ok: false,
    });
    expect(confirmIdentity).not.toHaveBeenCalled();
  });

  it("shows the API's sentence for a wrong proof", async () => {
    signedIn();
    vi.mocked(confirmIdentity).mockRejectedValue(
      apiError(400, { detail: "That password is not right." })
    );
    expect(await confirmItsYouAction(form({ password: "bad" }))).toEqual({
      ok: false,
      message: "That password is not right.",
    });
  });

  it("falls back to a plain sentence for a 400 with no detail or any other status", async () => {
    signedIn();
    vi.mocked(confirmIdentity).mockRejectedValue(apiError(400));
    expect(await confirmItsYouAction(form({ password: "x" }))).toMatchObject({
      ok: false,
    });
    vi.mocked(confirmIdentity).mockRejectedValue(apiError(500));
    expect(await confirmItsYouAction(form({ password: "x" }))).toMatchObject({
      ok: false,
    });
    expect(reportError).toHaveBeenCalledTimes(2);
  });
});
