import { beforeEach, describe, expect, it, vi } from "vitest";

const { confirmVerificationCode, redirect, reportError, sendVerificationCode } =
  vi.hoisted(() => ({
    confirmVerificationCode: vi.fn(),
    redirect: vi.fn((url: string) => {
      throw new Error(`REDIRECT ${url}`);
    }),
    reportError: vi.fn(),
    sendVerificationCode: vi.fn(),
  }));

vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/limited-account-api", () => ({
  confirmVerificationCode,
  sendVerificationCode,
}));

import {
  confirmVerificationAction,
  sendVerificationCodeAction,
} from "./actions";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  for (const mock of [
    confirmVerificationCode,
    redirect,
    reportError,
    sendVerificationCode,
  ]) {
    mock.mockClear();
  }
});

describe("confirmVerificationAction", () => {
  it("sends the six digits, ignoring spaces, and returns home when it is right", async () => {
    confirmVerificationCode.mockResolvedValue(undefined);
    await expect(
      confirmVerificationAction(form({ code: "123 456" }))
    ).rejects.toThrow("REDIRECT /?verify=done");
    expect(confirmVerificationCode).toHaveBeenCalledWith("tok-1", "123456");
  });

  it("does not call the API for a code that is not six digits", async () => {
    await expect(
      confirmVerificationAction(form({ code: "12" }))
    ).rejects.toThrow("REDIRECT /?verify=wrong");
    expect(confirmVerificationCode).not.toHaveBeenCalled();
  });

  it("says the code is wrong on a 400 and reports any other failure", async () => {
    const { AuthApiError } = await import("@barrelsgd/auth");
    confirmVerificationCode.mockRejectedValueOnce(
      new AuthApiError(400, "That code is wrong")
    );
    await expect(
      confirmVerificationAction(form({ code: "123456" }))
    ).rejects.toThrow("REDIRECT /?verify=wrong");
    expect(reportError).not.toHaveBeenCalled();

    confirmVerificationCode.mockRejectedValueOnce(new Error("down"));
    await expect(
      confirmVerificationAction(form({ code: "123456" }))
    ).rejects.toThrow("REDIRECT /?verify=failed");
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});

describe("sendVerificationCodeAction", () => {
  it("asks for a code and says so", async () => {
    sendVerificationCode.mockResolvedValue(undefined);
    await expect(sendVerificationCodeAction()).rejects.toThrow(
      "REDIRECT /?verify=sent"
    );
  });

  it("reports a failed send and tells the person", async () => {
    sendVerificationCode.mockRejectedValue(new Error("down"));
    await expect(sendVerificationCodeAction()).rejects.toThrow(
      "REDIRECT /?verify=send-failed"
    );
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
